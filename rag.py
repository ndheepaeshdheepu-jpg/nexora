import io
import json
import re
import threading

from pypdf import PdfReader

MODEL_NAME = "Qwen/Qwen3-4B"
_lock = threading.Lock()
_model = None
_tok = None


def _load():
    global _model, _tok
    if _model is not None:
        return
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer
    _tok = AutoTokenizer.from_pretrained(MODEL_NAME)
    if torch.cuda.is_available():
        _model = AutoModelForCausalLM.from_pretrained(
            MODEL_NAME, torch_dtype=torch.float16, device_map="auto")
    else:
        print("WARNING: no NVIDIA GPU found. Answers will be slow.")
        _model = AutoModelForCausalLM.from_pretrained(MODEL_NAME, torch_dtype=torch.bfloat16)
    _model.eval()


def _ask_model(prompt, max_new_tokens=512):
    import torch
    with _lock:
        _load()
        msgs = [{"role": "user", "content": prompt}]
        text = _tok.apply_chat_template(msgs, tokenize=False,
                                        add_generation_prompt=True, enable_thinking=False)
        inputs = _tok(text, return_tensors="pt").to(_model.device)
        with torch.no_grad():
            out = _model.generate(**inputs, max_new_tokens=max_new_tokens, do_sample=False)
        return _tok.decode(out[0][inputs.input_ids.shape[1]:], skip_special_tokens=True).strip()


def _chunks_from_pdf(pdf_bytes, name):
    chunks = []
    for number, page in enumerate(PdfReader(io.BytesIO(pdf_bytes)).pages, start=1):
        text = " ".join((page.extract_text() or "").split())
        for start in range(0, len(text), 800):
            piece = text[start:start + 1000].strip()
            if piece:
                chunks.append(f"[{name}, page {number}] {piece}")
    return chunks


def build_index(pdf_bytes, name="uploaded.pdf"):
    chunks = _chunks_from_pdf(pdf_bytes, name)
    if not chunks:
        raise ValueError("No text found in this PDF. Scanned PDFs need OCR first.")
    return {"chunks": chunks}


STOP = {"the", "a", "an", "is", "are", "of", "to", "in", "and", "or", "what", "which",
        "how", "why", "does", "do", "for", "on", "it", "this", "that", "be", "with", "as"}


def _top_chunks(index, question, k=5):
    words = {w for w in re.findall(r"[a-z0-9]+", question.lower()) if w not in STOP}
    scored = []
    for chunk in index["chunks"]:
        score = sum(1 for w in re.findall(r"[a-z0-9]+", chunk.lower()) if w in words)
        scored.append((score, chunk))
    scored.sort(key=lambda p: p[0], reverse=True)
    best = [c for s, c in scored[:k] if s > 0]
    return best or index["chunks"][:k]


def answer_question(index, question):
    context = "\n\n".join(_top_chunks(index, question))[:6000]
    prompt = ("Answer the student's question using ONLY the context below. "
              "If the answer is not in the context, reply exactly: Not found in the PDF.\n\n"
              f"Context:\n{context}\n\nQuestion: {question}")
    return _ask_model(prompt, max_new_tokens=512)


def generate_questions(index, kind, count):
    chunks = index["chunks"]
    step = max(1, len(chunks) // 8)
    context = "\n\n".join(chunks[::step][:8])[:6000]
    styles = {
        "mcq": "multiple-choice questions, each with 4 options; put the correct option text in \"answer\"",
        "short": "short-answer questions (1-2 sentences); put the model answer in \"answer\"",
        "long": "long-answer questions; put the key points in \"answer\"",
    }
    prompt = (f"From the text below, write {count} {styles.get(kind, styles['mcq'])}.\n"
              'Use ONLY the text. Return ONLY a JSON array. Each item has the keys '
              '"question", "options" (a list of 4 strings for MCQ, otherwise an empty list) and "answer".\n\n'
              f"Text:\n{context}")
    raw = _ask_model(prompt, max_new_tokens=1200)
    start, end = raw.find("["), raw.rfind("]")
    try:
        return json.loads(raw[start:end + 1])
    except Exception:
        return [{"question": raw, "options": [], "answer": ""}]

