import os
import re
import json
import base64
from datetime import datetime
from functools import wraps

import pymysql
import requests
from dotenv import load_dotenv
from flask import Flask, request, jsonify, session, redirect, render_template, g
from rag import build_index, answer_question, generate_questions

load_dotenv()

app = Flask(__name__)
app.secret_key = os.getenv("FLASK_SECRET_KEY", "dev-secret")
MAX_PDF_BYTES = 12 * 1024 * 1024
app.config["MAX_CONTENT_LENGTH"] = MAX_PDF_BYTES + 512 * 1024

SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = os.getenv("SUPABASE_ANON_KEY", "")
GEMINI_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
PASS_MARK = 40  # percent needed to pass


# ---------------- Database helpers ----------------
def db():
    return pymysql.connect(
        host=os.getenv("MYSQL_HOST", "localhost"),
        port=int(os.getenv("MYSQL_PORT", "3306")),
        user=os.getenv("MYSQL_USER", "root"),
        password=os.getenv("MYSQL_PASSWORD", ""),
        database=os.getenv("MYSQL_DATABASE", "nexora"),
        cursorclass=pymysql.cursors.DictCursor,
        autocommit=True,
        **({"ssl": {"ca": "ca.pem"}} if os.getenv("MYSQL_HOST", "localhost") != "localhost" else {}),
    )


def fetch(sql, params=(), one=False):
    conn = db()
    try:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return cur.fetchone() if one else cur.fetchall()
    finally:
        conn.close()


def run(sql, params=()):
    conn = db()
    try:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return cur.lastrowid
    finally:
        conn.close()


def clean(row):
    if row is None:
        return None
    return {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in row.items()}


def clean_list(rows):
    return [clean(r) for r in rows]


def err(msg, code=400):
    return jsonify(error=msg), code


# ---------------- Auth helpers ----------------
def login_required(role=None):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = session.get("user")
            if not user:
                return err("Please log in first", 401)
            if role and user["role"] != role:
                return err("This area is not available for your account", 403)
            g.user = user
            return fn(*args, **kwargs)
        return wrapper
    return decorator


def sb_headers():
    return {"apikey": SUPABASE_KEY, "Content-Type": "application/json"}


def sb_message(data, fallback):
    return (data.get("msg") or data.get("error_description")
            or data.get("message") or data.get("error") or fallback)


def own_exam(exam_id):
    return fetch("SELECT * FROM exams WHERE id=%s AND faculty_id=%s",
                 (exam_id, g.user["id"]), one=True)


# ---------------- Gemini AI helpers ----------------
def gemini_generate(prompt, json_mode=False):
    if not GEMINI_KEY:
        return None
    body = {"contents": [{"parts": [{"text": prompt}]}]}
    if json_mode:
        body["generationConfig"] = {"responseMimeType": "application/json"}
    r = requests.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent",
        headers={"x-goog-api-key": GEMINI_KEY, "Content-Type": "application/json"},
        json=body, timeout=90)
    if r.status_code != 200:
        raise RuntimeError(r.text[:300])
    return r.json()["candidates"][0]["content"]["parts"][0]["text"]


def parse_json_text(text):
    cleaned = text.strip().replace("```json", "").replace("```", "").strip()
    return json.loads(cleaned)


def fallback_questions(topic, count):
    return [{
        "question_text": f"Sample question {i + 1} about {topic}: which option is correct?",
        "options": ["Option A", "Option B", "Option C", "Option D"],
        "correct_option": "A",
        "marks": 1,
        "explanation": "Add GEMINI_API_KEY to .env to get real AI-generated questions.",
    } for i in range(count)]


def normalize(item, default_topic=""):
    """Turn any question dict into the exact shape the database expects, or None."""
    try:
        question_text = str(item.get("question_text", "")).strip()
        opts = item.get("options") or [item.get(f"option_{x}") for x in "abcd"]
        opts = [str(o).strip() for o in opts]
        correct = str(item.get("correct_option", "")).strip().upper()[:1]
        if not question_text or len(opts) != 4 or not all(opts):
            return None
        if not correct or correct not in "ABCD":
            return None
        return {
            "topic": str(item.get("topic") or default_topic or "").strip()[:150],
            "question_text": question_text,
            "option_a": opts[0], "option_b": opts[1],
            "option_c": opts[2], "option_d": opts[3],
            "correct_option": correct,
            "marks": max(1, min(int(item.get("marks") or 1), 10)),
            "explanation": str(item.get("explanation") or ""),
        }
    except (ValueError, TypeError, AttributeError):
        return None


def insert_question(exam_id, q):
    run("""INSERT INTO questions (exam_id, topic, question_text, option_a, option_b, option_c,
           option_d, correct_option, marks, explanation)
           VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (exam_id, q["topic"], q["question_text"], q["option_a"], q["option_b"],
         q["option_c"], q["option_d"], q["correct_option"], q["marks"], q["explanation"]))


def build_review(questions, answers):
    score = total = 0
    items = []
    for q in questions:
        total += q["marks"]
        chosen = str(answers.get(str(q["id"]), "")).upper()[:1]
        correct = chosen == q["correct_option"]
        if correct:
            score += q["marks"]
        items.append({
            "question_text": q["question_text"],
            "options": [q["option_a"], q["option_b"], q["option_c"], q["option_d"]],
            "chosen": chosen or None,
            "correct_option": q["correct_option"],
            "explanation": q["explanation"],
            "correct": correct,
        })
    percent = round(score * 100 / total, 2) if total else 0
    return score, total, percent, items


# ---------------- Page routes ----------------
from werkzeug.exceptions import HTTPException


@app.errorhandler(Exception)
def handle_error(e):
    if not request.path.startswith("/api/"):
        if isinstance(e, HTTPException):
            return e
        return "Internal server error", 500
    if isinstance(e, HTTPException):
        return jsonify(error=e.description), e.code
    app.logger.exception(e)
    return jsonify(error=f"Server error: {e}"), 500
@app.get("/")
def home():
    return render_template("landing.html")


@app.get("/login")
def login_page():
    user = session.get("user")
    if user:
        return redirect(f"/{user['role']}")
    return render_template("login.html")


@app.get("/<role>")
def portal(role):
    if role not in ("student", "faculty"):
        return redirect("/")
    user = session.get("user")
    if not user:
        return redirect("/login")
    if user["role"] != role:
        return redirect(f"/{user['role']}")
    return render_template("portal.html", role=role)


# ---------------- Authentication API ----------------
@app.post("/api/signup")
def signup():
    d = request.get_json(silent=True) or {}
    name = (d.get("full_name") or "").strip()
    email = (d.get("email") or "").strip().lower()
    password = d.get("password") or ""
    role = d.get("role")
    if not name or not email or len(password) < 6:
        return err("Enter your name, email and a password of at least 6 characters")
    if role not in ("student", "faculty"):
        return err("Choose Student or Faculty")
    if not SUPABASE_URL:
        return err("Supabase is not configured in .env", 500)
    if fetch("SELECT id FROM users WHERE email=%s", (email,), one=True):
        return err("An account with this email already exists", 409)

    r = requests.post(f"{SUPABASE_URL}/auth/v1/signup",
                      json={"email": email, "password": password},
                      headers=sb_headers(), timeout=20)
    data = r.json() if r.content else {}
    if r.status_code >= 400:
        return err(sb_message(data, "Sign up failed"), 400)

    sb_id = (data.get("user") or data).get("id")
    run("INSERT INTO users (supabase_id, email, full_name, role) VALUES (%s,%s,%s,%s)",
        (sb_id, email, name, role))
    return jsonify(ok=True, message="Account created. You can now sign in.")


@app.post("/api/login")
def login():
    d = request.get_json(silent=True) or {}
    email = (d.get("email") or "").strip().lower()
    password = d.get("password") or ""
    role = d.get("role", "student")
    if not email or not password:
        return err("Email and password are required")
    if not SUPABASE_URL:
        return err("Supabase is not configured in .env", 500)

    r = requests.post(f"{SUPABASE_URL}/auth/v1/token?grant_type=password",
                      json={"email": email, "password": password},
                      headers=sb_headers(), timeout=20)
    data = r.json() if r.content else {}
    if r.status_code != 200 or "access_token" not in data:
        return err(sb_message(data, "Invalid email or password"), 401)

    user = fetch("SELECT * FROM users WHERE email=%s", (email,), one=True)
    if not user:
        return err("No portal account for this email. Please sign up first.", 404)
    if user["role"] != role:
        return err(f"This account is a {user['role']} account. Please use the "
                   f"{user['role'].title()} login.", 403)

    session.clear()
    session["user"] = {"id": user["id"], "role": user["role"],
                       "name": user["full_name"], "email": user["email"]}
    return jsonify(ok=True, redirect=f"/{user['role']}")


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
@login_required()
def me():
    return jsonify(g.user)


# ---------------- Student API ----------------
@app.get("/api/student/exams")
@login_required("student")
def student_exams():
    rows = fetch("""
        SELECT e.id, e.title, e.subject, e.starts_at, e.duration_minutes,
               (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS question_count,
               r.id AS result_id, r.score, r.total, r.percent
        FROM exams e
        LEFT JOIN results r ON r.exam_id = e.id AND r.student_id = %s
        WHERE e.published = 1
        ORDER BY e.starts_at
    """, (g.user["id"],))
    return jsonify(clean_list(rows))


@app.get("/api/student/exams/<int:exam_id>")
@login_required("student")
def start_exam(exam_id):
    exam = fetch("SELECT * FROM exams WHERE id=%s AND published=1", (exam_id,), one=True)
    if not exam:
        return err("Exam not found or not published", 404)
    if fetch("SELECT id FROM results WHERE exam_id=%s AND student_id=%s",
             (exam_id, g.user["id"]), one=True):
        return err("You have already submitted this exam", 409)
    questions = fetch("""SELECT id, topic, question_text, option_a, option_b, option_c,
                         option_d, marks FROM questions WHERE exam_id=%s ORDER BY id""", (exam_id,))
    if not questions:
        return err("This exam has no questions yet", 400)
    return jsonify(exam=clean(exam), questions=clean_list(questions))


@app.post("/api/student/exams/<int:exam_id>/submit")
@login_required("student")
def submit_exam(exam_id):
    answers = (request.get_json(silent=True) or {}).get("answers", {})
    if not isinstance(answers, dict):
        answers = {}
    if not fetch("SELECT id FROM exams WHERE id=%s AND published=1", (exam_id,), one=True):
        return err("Exam not found", 404)
    if fetch("SELECT id FROM results WHERE exam_id=%s AND student_id=%s",
             (exam_id, g.user["id"]), one=True):
        return err("You have already submitted this exam", 409)

    questions = fetch("SELECT * FROM questions WHERE exam_id=%s ORDER BY id", (exam_id,))
    score, total, percent, items = build_review(questions, answers)
    run("""INSERT INTO results (exam_id, student_id, score, total, percent, answers_json)
           VALUES (%s,%s,%s,%s,%s,%s)""",
        (exam_id, g.user["id"], score, total, percent, json.dumps(answers)))
    return jsonify(score=score, total=total, percent=percent, review=items)


@app.get("/api/student/results")
@login_required("student")
def student_results():
    rows = fetch("""SELECT r.id, r.score, r.total, r.percent, r.submitted_at, e.title, e.subject
                    FROM results r JOIN exams e ON e.id = r.exam_id
                    WHERE r.student_id=%s ORDER BY r.submitted_at DESC""", (g.user["id"],))
    return jsonify(clean_list(rows))


@app.get("/api/student/results/<int:result_id>")
@login_required("student")
def result_detail(result_id):
    r = fetch("SELECT * FROM results WHERE id=%s AND student_id=%s",
              (result_id, g.user["id"]), one=True)
    if not r:
        return err("Result not found", 404)
    questions = fetch("SELECT * FROM questions WHERE exam_id=%s ORDER BY id", (r["exam_id"],))
    raw = r["answers_json"]
    answers = raw if isinstance(raw, dict) else json.loads(raw or "{}")
    _, _, _, items = build_review(questions, answers)
    return jsonify(score=r["score"], total=r["total"], percent=r["percent"], review=items)


@app.post("/api/ai/tutor")
@login_required()
def tutor():
    message = ((request.get_json(silent=True) or {}).get("message") or "").strip()
    if not message:
        return err("Type a question first")
    try:
        text = gemini_generate("You are a friendly university tutor. Answer clearly and concisely:\n"
                               + message)
    except Exception as e:
        return err(f"AI request failed: {e}", 502)
    if text is None:
        text = "The AI is not configured yet. Add GEMINI_API_KEY to your .env file and restart the server."
    return jsonify(answer=text)


# ---------------- Faculty API ----------------
@app.get("/api/faculty/overview")
@login_required("faculty")
def faculty_overview():
    stats = fetch("""SELECT COUNT(*) AS attempts, AVG(r.percent) AS avg_percent,
                     MAX(r.percent) AS highest, MIN(r.percent) AS lowest,
                     SUM(r.percent >= %s) AS passed
                     FROM results r JOIN exams e ON e.id = r.exam_id
                     WHERE e.faculty_id = %s""", (PASS_MARK, g.user["id"]), one=True)
    counts = fetch("""SELECT (SELECT COUNT(*) FROM exams WHERE faculty_id=%s) AS exams,
                      (SELECT COUNT(*) FROM questions q JOIN exams e ON e.id=q.exam_id
                       WHERE e.faculty_id=%s) AS questions""",
                   (g.user["id"], g.user["id"]), one=True)
    attempts = stats["attempts"] or 0
    passed = int(stats["passed"] or 0)
    return jsonify(
        exams=counts["exams"], questions=counts["questions"], attempts=attempts,
        avg_percent=round(float(stats["avg_percent"] or 0), 2),
        highest=round(float(stats["highest"] or 0), 2),
        lowest=round(float(stats["lowest"] or 0), 2),
        pass_rate=round(passed * 100 / attempts, 1) if attempts else 0,
    )


@app.get("/api/faculty/exams")
@login_required("faculty")
def faculty_exams():
    rows = fetch("""SELECT e.*,
                    (SELECT COUNT(*) FROM questions q WHERE q.exam_id = e.id) AS question_count,
                    (SELECT COUNT(*) FROM results r WHERE r.exam_id = e.id) AS attempts,
                    (SELECT AVG(r.percent) FROM results r WHERE r.exam_id = e.id) AS avg_percent
                    FROM exams e WHERE e.faculty_id=%s ORDER BY e.starts_at DESC""",
                 (g.user["id"],))
    out = clean_list(rows)
    for e in out:
        e["avg_percent"] = round(float(e["avg_percent"]), 2) if e["avg_percent"] is not None else None
    return jsonify(out)


@app.post("/api/faculty/exams")
@login_required("faculty")
def create_exam():
    d = request.get_json(silent=True) or {}
    title = (d.get("title") or "").strip()
    subject = (d.get("subject") or "").strip()
    try:
        starts = datetime.fromisoformat(d.get("starts_at") or "")
        duration = int(d.get("duration_minutes") or 60)
    except (ValueError, TypeError):
        return err("Check the date, time and duration")
    if not title or not subject or duration < 1:
        return err("Title, subject and a valid duration are required")
    new_id = run("""INSERT INTO exams (faculty_id, title, subject, starts_at, duration_minutes, published)
                    VALUES (%s,%s,%s,%s,%s,%s)""",
                 (g.user["id"], title, subject, starts, duration, 1 if d.get("published") else 0))
    return jsonify(ok=True, id=new_id), 201


@app.post("/api/faculty/exams/<int:exam_id>/publish")
@login_required("faculty")
def toggle_publish(exam_id):
    exam = own_exam(exam_id)
    if not exam:
        return err("Exam not found", 404)
    new_state = 0 if exam["published"] else 1
    run("UPDATE exams SET published=%s WHERE id=%s", (new_state, exam_id))
    return jsonify(published=bool(new_state))


@app.delete("/api/faculty/exams/<int:exam_id>")
@login_required("faculty")
def delete_exam(exam_id):
    if not own_exam(exam_id):
        return err("Exam not found", 404)
    run("DELETE FROM exams WHERE id=%s", (exam_id,))
    return jsonify(ok=True)


@app.get("/api/faculty/exams/<int:exam_id>/questions")
@login_required("faculty")
def list_questions(exam_id):
    if not own_exam(exam_id):
        return err("Exam not found", 404)
    rows = fetch("SELECT * FROM questions WHERE exam_id=%s ORDER BY id", (exam_id,))
    return jsonify(clean_list(rows))


@app.post("/api/faculty/exams/<int:exam_id>/questions")
@login_required("faculty")
def add_questions(exam_id):
    if not own_exam(exam_id):
        return err("Exam not found", 404)
    d = request.get_json(silent=True) or {}
    saved = 0
    for raw in d.get("questions") or []:
        q = normalize(raw, d.get("topic", ""))
        if q:
            insert_question(exam_id, q)
            saved += 1
    if not saved:
        return err("No valid questions. Fill in every field and choose a correct option (A to D).")
    return jsonify(ok=True, saved=saved), 201


@app.delete("/api/faculty/questions/<int:question_id>")
@login_required("faculty")
def delete_question(question_id):
    q = fetch("SELECT exam_id FROM questions WHERE id=%s", (question_id,), one=True)
    if not q or not own_exam(q["exam_id"]):
        return err("Question not found", 404)
    run("DELETE FROM questions WHERE id=%s", (question_id,))
    return jsonify(ok=True)


@app.post("/api/faculty/ai/generate")
@login_required("faculty")
def ai_generate():
    d = request.get_json(silent=True) or {}
    topic = (d.get("topic") or "").strip()
    difficulty = d.get("difficulty", "Medium")
    count = max(1, min(int(d.get("count") or 5), 20))
    if not topic:
        return err("Enter a topic first")

    prompt = (
        f'Create {count} multiple-choice questions on "{topic}" at {difficulty} difficulty '
        "for a university exam. Return ONLY a JSON array. Each item must have the keys: "
        "question_text (string), options (array of exactly 4 strings), "
        'correct_option (one of "A","B","C","D"), marks (integer 1-5), explanation (short string).'
    )
    try:
        text = gemini_generate(prompt, json_mode=True)
        items = parse_json_text(text) if text else fallback_questions(topic, count)
    except Exception as e:
        return err(f"AI request failed: {e}", 502)

    if isinstance(items, dict):
        items = items.get("questions", [])
    questions = [q for q in (normalize(i, topic) for i in (items or [])) if q]
    if not questions:
        return err("The AI did not return usable questions. Please try again.", 502)
    return jsonify(questions=questions)


@app.get("/api/faculty/students")
@login_required("faculty")
def faculty_students():
    rows = fetch("""SELECT DISTINCT u.id, u.full_name, u.email
                    FROM results r
                    JOIN exams e ON e.id = r.exam_id
                    JOIN users u ON u.id = r.student_id
                    WHERE e.faculty_id = %s
                    ORDER BY u.full_name""", (g.user["id"],))
    return jsonify(clean_list(rows))


@app.get("/api/faculty/students/<int:student_id>/analytics")
@login_required("faculty")
def student_analytics(student_id):
    results = fetch("""SELECT r.exam_id, r.percent, r.answers_json, r.submitted_at, e.title, e.subject
                       FROM results r
                       JOIN exams e ON e.id = r.exam_id
                       WHERE r.student_id = %s AND e.faculty_id = %s
                       ORDER BY r.submitted_at""", (student_id, g.user["id"]))
    if not results:
        return err("This student has no results in your exams yet", 404)

    totals = {"correct": 0, "wrong": 0, "skipped": 0}
    topics = {}
    exams_out = []
    for r in results:
        raw = r["answers_json"]
        answers = raw if isinstance(raw, dict) else json.loads(raw or "{}")
        questions = fetch("SELECT id, topic, correct_option FROM questions WHERE exam_id = %s",
                          (r["exam_id"],))
        ex = {"correct": 0, "wrong": 0, "skipped": 0}
        for q in questions:
            chosen = str(answers.get(str(q["id"]), "")).upper()[:1]
            topic = q["topic"] or "General"
            t = topics.setdefault(topic, {"correct": 0, "total": 0})
            t["total"] += 1
            if not chosen:
                key = "skipped"
            elif chosen == q["correct_option"]:
                key = "correct"
                t["correct"] += 1
            else:
                key = "wrong"
            ex[key] += 1
            totals[key] += 1
        exams_out.append({
            "title": r["title"], "subject": r["subject"],
            "percent": float(r["percent"]), "date": r["submitted_at"].isoformat(), **ex})

    topic_list = [{"topic": k, "correct": v["correct"], "total": v["total"],
                   "accuracy": round(v["correct"] * 100 / v["total"], 1)}
                  for k, v in topics.items() if v["total"]]
    ranked = sorted(topic_list, key=lambda t: t["accuracy"])
    avg = sum(e["percent"] for e in exams_out) / len(exams_out)

    insights = [f"Average score across {len(exams_out)} exam(s): {avg:.1f}%."]
    if len(exams_out) >= 2:
        change = exams_out[-1]["percent"] - exams_out[0]["percent"]
        trend = "improving" if change > 0 else "declining" if change < 0 else "steady"
        insights.append(f"Performance is {trend} ({change:+.1f} points from the first exam to the latest).")
    if ranked:
        insights.append(f"Weakest topic: {ranked[0]['topic']} ({ranked[0]['accuracy']}% correct). Revision is recommended here.")
        if len(ranked) > 1:
            insights.append(f"Strongest topic: {ranked[-1]['topic']} ({ranked[-1]['accuracy']}% correct).")
    if totals["skipped"]:
        insights.append(f"{totals['skipped']} question(s) were left unanswered. Check time management.")

    return jsonify(
        exams=exams_out,
        pie=totals,
        topics=sorted(topic_list, key=lambda t: t["accuracy"], reverse=True),
        insights=insights,
    )
@app.get("/api/faculty/exams/<int:exam_id>/results")
@login_required("faculty")
def faculty_results(exam_id):
    if not own_exam(exam_id):
        return err("Exam not found", 404)
    rows = fetch("""SELECT r.id, r.score, r.total, r.percent, r.submitted_at, u.full_name, u.email
                    FROM results r JOIN users u ON u.id = r.student_id
                    WHERE r.exam_id=%s ORDER BY r.percent DESC""", (exam_id,))
    return jsonify(clean_list(rows))


# ---------- Answer Generator (student) ----------
PDF_INDEXES = {}


def _student_key():
    return str(session.get("user_id", "anon"))


@app.route("/api/student/answer/upload", methods=["POST"])
@login_required("student")
def answer_upload():
    f = request.files.get("pdf")
    if not f:
        return jsonify({"error": "Choose a PDF file first."}), 400
    try:
        PDF_INDEXES[_student_key()] = build_index(f.read(), f.filename)
    except Exception as e:
        return jsonify({"error": f"Could not read the PDF: {e}"}), 500
    return jsonify({"ok": True, "name": f.filename,
                    "chunks": len(PDF_INDEXES[_student_key()]["chunks"])})


@app.route("/api/student/answer/ask", methods=["POST"])
@login_required("student")
def answer_ask():
    idx = PDF_INDEXES.get(_student_key())
    if not idx:
        return jsonify({"error": "Upload a PDF first."}), 400
    question = (request.get_json(silent=True) or {}).get("question", "").strip()
    if not question:
        return jsonify({"error": "Type a question first."}), 400
    try:
        return jsonify({"answer": answer_question(idx, question)})
    except Exception as e:
        return jsonify({"error": f"Model error: {e}"}), 500


@app.route("/api/student/answer/generate", methods=["POST"])
@login_required("student")
def answer_generate():
    idx = PDF_INDEXES.get(_student_key())
    if not idx:
        return jsonify({"error": "Upload a PDF first."}), 400
    data = request.get_json(silent=True) or {}
    count = max(1, min(int(data.get("count", 5)), 20))
    try:
        return jsonify({"questions": generate_questions(idx, data.get("kind", "mcq"), count)})
    except Exception as e:
        return jsonify({"error": f"Model error: {e}"}), 500
# ---------- end Answer Generator ----------


import base64 as _b64
import json as _json
import requests as _requests

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")


def gemini_request(parts, json_mode=True):
    if not GEMINI_API_KEY:
        raise RuntimeError("GEMINI_API_KEY is missing in the Render Environment settings.")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    body = {"contents": [{"parts": parts}]}
    if json_mode:
        body["generationConfig"] = {"responseMimeType": "application/json"}
    r = _requests.post(url, params={"key": GEMINI_API_KEY}, json=body, timeout=120)
    if r.status_code != 200:
        raise RuntimeError(f"Gemini error {r.status_code}: {r.text[:300]}")
    text = r.json()["candidates"][0]["content"]["parts"][0]["text"]
    return _json.loads(text) if json_mode else text


@app.route("/api/faculty/ai/pdf-generate", methods=["POST"])
@login_required("faculty")
def ai_pdf_generate():
    f = next(iter(request.files.values()), None)
    if not f:
        return jsonify({"error": "Choose a PDF file first."}), 400
    data = f.read()
    if len(data) > MAX_PDF_BYTES:
        return jsonify({"error": "PDF is too large (max 12 MB)."}), 413
    count = max(1, min(int(request.form.get("count", 5)), 20))
    difficulty = request.form.get("difficulty", "medium")
    prompt = (f"Read this PDF and write {count} {difficulty} exam questions based only on its content. "
              'Return a JSON object with key "questions": a list where each item has '
              '"question" (string), "options" (list of 4 strings), "answer" (the correct option text) '
              'and "explanation" (one short sentence).')
    try:
        result = gemini_request([
            {"inline_data": {"mime_type": "application/pdf", "data": _b64.b64encode(data).decode()}},
            {"text": prompt},
        ])
    except Exception as e:
        return jsonify({"error": str(e)}), 500
    return jsonify({"questions": result.get("questions", [])})


if __name__ == "__main__":
    app.run(debug=True, port=5000)



