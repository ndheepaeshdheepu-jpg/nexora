const ROLE = document.body.dataset.role;
const PASS = 40;
const main = document.getElementById('main');
const $ = (s, root = document) => root.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = d => d ? new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—';
const pad = n => String(n).padStart(2, '0');

let ME = null;
let EXAM = null;
let examTimer = null;
let CURRENT = 'dashboard';
let lastExam = null;

const NAV = {
  student: [
    ['dashboard', 'Dashboard', '🏠'], ['exams', 'My Examinations', '📝'], ['calendar', 'Calendar', '📅'],
    ['results', 'Results', '🏆'], ['analytics', 'AI Analytics', '📊'],
    ['profile', 'Profile', '👤'], ['games', 'Learning Games', '🧩'],['answers', 'Answer Generator', '✍️'],
  ],
  faculty: [
    ['dashboard', 'Teacher Dashboard', '🏠'], ['create', 'Exam Creation', '➕'], ['bank', 'Question Bank', '🗂️'],
    ['studio', 'AI Question Studio', '✨'], ['evaluate', 'Student Evaluation', '👥'],
    ['reports', 'Report Analytics', '📈'], ['profile', 'Profile', '👤'],    ['pdfai', 'PDF Question Creator', '📄'],    ['studentai', 'Student AI Report', '🥧'],
  ]
};

// ---------- Core helpers ----------
async function api(path, method = 'GET', body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = {};
  try { data = await res.json(); } catch (_) {}
  if (res.status === 401) { location.href = '/'; throw new Error('Session expired'); }
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function toast(msg, ok = true) {
  const t = document.createElement('div');
  t.className = 'toast ' + (ok ? 'ok' : 'bad');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

const header = (title, sub) => `<header class="page-head"><h1>${esc(title)}</h1><p>${esc(sub)}</p></header>`;
const stat = (label, value) => `<div class="card tilt stat-card"><p class="muted">${label}</p><h2>${value}</h2></div>`;
const noExams = () => { main.innerHTML = header('No exams yet', '') + '<p class="muted">Create an exam in Exam Creation first.</p>'; };
const optionsFor = (exams, selected) => exams.map(e =>
  `<option value="${e.id}" ${String(e.id) === String(selected) ? 'selected' : ''}>${esc(e.title)}</option>`).join('');

function examCard(e) {
  const done = e.percent !== null && e.percent !== undefined;
  const action = done
    ? `<button class="btn ghost" data-act="review" data-id="${e.result_id}">View result</button>`
    : `<button class="btn primary" data-act="start" data-id="${e.id}" ${e.question_count ? '' : 'disabled'}>${e.question_count ? 'Start exam' : 'No questions yet'}</button>`;
  return `<article class="card tilt exam-card">
    <span class="tag ${done ? 'ok' : 'accent'}">${done ? `Score ${Math.round(e.percent)}%` : 'Open'}</span>
    <h3>${esc(e.title)}</h3>
    <p class="muted">${esc(e.subject)}</p>
    <p class="meta">📅 ${fmt(e.starts_at)} · ⏱ ${e.duration_minutes} mins · ❓ ${e.question_count} Qs</p>
    ${action}
  </article>`;
}

function examTable(list) {
  return `<div class="card table-wrap"><table>
    <thead><tr><th>Title</th><th>Subject</th><th>Starts</th><th>Qs</th><th>Attempts</th><th>Avg %</th><th>Status</th><th></th></tr></thead>
    <tbody>${list.map(e => `<tr>
      <td>${esc(e.title)}</td><td>${esc(e.subject)}</td><td>${fmt(e.starts_at)}</td>
      <td>${e.question_count}</td><td>${e.attempts}</td><td>${e.avg_percent ?? '—'}</td>
      <td><span class="tag ${e.published ? 'ok' : 'warn'}">${e.published ? 'Published' : 'Draft'}</span></td>
      <td class="row-actions">
        <button class="btn ghost small" data-act="publish" data-id="${e.id}">${e.published ? 'Unpublish' : 'Publish'}</button>
        <button class="btn danger small" data-act="delExam" data-id="${e.id}">Delete</button>
      </td></tr>`).join('') || '<tr><td colspan="8" class="muted">No exams yet.</td></tr>'}
    </tbody></table></div>`;
}

function renderReview(d) {
  main.innerHTML = `${header('Result review', 'Here is how you performed.')}
    <div class="card center">
      <h2>${d.score} / ${d.total} <span class="muted">(${d.percent}%)</span></h2>
      <span class="tag ${d.percent >= PASS ? 'ok' : 'bad'}">${d.percent >= PASS ? 'Passed' : 'Not passed'}</span>
    </div>
    ${d.review.map((q, i) => `<article class="card review-item">
      <p><b>Q${i + 1}.</b> ${esc(q.question_text)}</p>
      <ul class="review-opts">${q.options.map((o, j) => {
        const L = 'ABCD'[j];
        const cls = L === q.correct_option ? 'right' : (L === q.chosen ? 'wrong' : '');
        return `<li class="${cls}">${L}. ${esc(o)}</li>`;
      }).join('')}</ul>
      <p class="muted">Your answer: ${q.chosen || 'Not answered'} · Correct: ${q.correct_option}</p>
      ${q.explanation ? `<p class="explain">💡 ${esc(q.explanation)}</p>` : ''}
    </article>`).join('')}
    <button class="btn primary" data-view="results">Back to results</button>`;
}

// ---------- Student views ----------
async function stDashboard() {
  const [exams, results] = await Promise.all([api('/api/student/exams'), api('/api/student/results')]);
  const avg = results.length ? results.reduce((s, r) => s + r.percent, 0) / results.length : 0;
  const open = exams.filter(e => e.percent == null);
  main.innerHTML = `${header(`Welcome back, ${ME.name.split(' ')[0]} 👋`, 'Here is your examination overview.')}
    <section class="stats">
      ${stat('Open / upcoming', open.length)}
      ${stat('Completed', results.length)}
      ${stat('Average score', avg.toFixed(1) + '%')}
    </section>
    <h2>Upcoming examinations</h2>
    <section class="grid">${open.map(examCard).join('') || '<p class="muted">No upcoming exams right now.</p>'}</section>`;
}

async function stExams() {
  const exams = await api('/api/student/exams');
  main.innerHTML = header('My Examinations', 'Start your open exams or review completed ones.')
    + `<section class="grid">${exams.map(examCard).join('') || '<p class="muted">No exams have been published yet.</p>'}</section>`;
}

async function stCalendar() {
  const exams = await api('/api/student/exams');
  const sorted = [...exams].sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at));
  main.innerHTML = header('Calendar', 'Your scheduled examinations in date order.') + `<div class="timeline">
    ${sorted.map(e => `<div class="card tilt row">
      <div class="date-badge">${new Date(e.starts_at).toLocaleDateString([], { day: '2-digit', month: 'short' })}</div>
      <div style="flex:1"><h3>${esc(e.title)}</h3><p class="muted">${fmt(e.starts_at)} · ${e.duration_minutes} mins</p></div>
      <span class="tag ${e.percent == null ? 'accent' : 'ok'}">${e.percent == null ? 'Scheduled' : 'Completed'}</span>
    </div>`).join('') || '<p class="muted">Nothing scheduled.</p>'}
  </div>`;
}

async function stResults() {
  const rows = await api('/api/student/results');
  main.innerHTML = header('Results', 'Your submitted examinations and scores.') + `
    <div class="card table-wrap"><table>
      <thead><tr><th>Examination</th><th>Subject</th><th>Score</th><th>Percent</th><th>Submitted</th><th></th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${esc(r.title)}</td><td>${esc(r.subject)}</td><td>${r.score} / ${r.total}</td>
        <td><span class="tag ${r.percent >= PASS ? 'ok' : 'bad'}">${r.percent}%</span></td>
        <td>${fmt(r.submitted_at)}</td>
        <td><button class="btn ghost small" data-act="review" data-id="${r.id}">Review</button></td>
      </tr>`).join('') || '<tr><td colspan="6" class="muted">No results yet.</td></tr>'}</tbody>
    </table></div>`;
}

function stAssistant() {
  main.innerHTML = header('AI Student Assistant', 'Ask about any topic. Powered by Gemini.') + `
    <div class="card chat">
      <div id="chatLog" class="chat-log">
        <div class="bubble bot">Hi ${esc(ME.name)}! Ask me to explain a topic, quiz you, or summarise a chapter.</div>
      </div>
      <form id="chatForm" class="chat-form">
        <input id="chatIn" placeholder="Type your question..." required>
        <button class="btn primary">Send</button>
      </form>
    </div>`;
  const addBubble = (who, text) => {
    const d = document.createElement('div');
    d.className = `bubble ${who}`;
    d.textContent = text;
    $('#chatLog').appendChild(d);
    $('#chatLog').scrollTop = 1e9;
    return d;
  };
  $('#chatForm').onsubmit = async e => {
    e.preventDefault();
    const input = $('#chatIn');
    const text = input.value.trim();
    if (!text) return;
    addBubble('user', text);
    input.value = '';
    const thinking = addBubble('bot', 'Thinking…');
    try {
      const r = await api('/api/ai/tutor', 'POST', { message: text });
      thinking.textContent = r.answer;
    } catch (err) {
      thinking.textContent = err.message;
    }
  };
}

async function stAnalytics() {
  const rows = (await api('/api/student/results')).slice().reverse();
  const avg = rows.length ? rows.reduce((s, r) => s + r.percent, 0) / rows.length : 0;
  const best = rows.length ? Math.max(...rows.map(r => r.percent)) : 0;
  const passed = rows.filter(r => r.percent >= PASS).length;
  const insight = avg >= 75
    ? 'Excellent consistency. Try harder exams to push further.'
    : avg >= PASS
      ? 'You are passing. Review the questions you missed in Results.'
      : 'Focus on weaker topics and practise with the AI Assistant.';
  main.innerHTML = header('AI Performance Analytics', 'Your trend across submitted exams.') + `
    <section class="stats">${stat('Average', avg.toFixed(1) + '%')}${stat('Best score', best + '%')}${stat('Passed', `${passed}/${rows.length}`)}</section>
    <div class="card"><h3>Score trend</h3><div class="bars">
      ${rows.map(r => `<div class="bar-wrap" title="${esc(r.title)}: ${r.percent}%">
        <div class="bar" style="height:${Math.max(4, r.percent)}%"></div><small>${esc(r.title.slice(0, 10))}</small></div>`).join('')
        || '<p class="muted">Submit an exam to see your trend.</p>'}
    </div></div>
    <div class="card"><h3>Performance insight</h3><p>${insight}</p></div>`;
}

// ---------- Exam engine ----------
async function startExam(examId) {
  const data = await api(`/api/student/exams/${examId}`);
  if (!confirm(`Start "${data.exam.title}"? The timer begins immediately.`)) return;
  EXAM = {
    exam: data.exam, qs: data.questions, idx: 0, answers: {}, marked: new Set(),
    endAt: Date.now() + data.exam.duration_minutes * 60000
  };
  document.querySelectorAll('.nav-link').forEach(b => b.classList.remove('active'));
  renderExamShell();
  paintExam();
  tick();
  examTimer = setInterval(tick, 1000);
}

function renderExamShell() {
  main.innerHTML = `
    <header class="card exam-head">
      <div><h2>${esc(EXAM.exam.title)}</h2><p class="muted">${esc(EXAM.exam.subject)} · ${EXAM.qs.length} questions</p></div>
      <div class="timer" id="timer">--:--:--</div>
      <button class="btn danger" id="submitExamBtn">Submit exam</button>
    </header>
    <section class="exam-layout">
      <div class="card tilt question-card" id="qCard"></div>
      <aside class="card navigator">
        <h3>Question navigator</h3>
        <div class="legend">
          <span><span class="dot answered"></span>Answered</span>
          <span><span class="dot marked"></span>Review</span>
          <span><span class="dot"></span>Unanswered</span>
        </div>
        <div class="nav-grid" id="qNav"></div>
        <p class="muted" id="progressTxt"></p>
      </aside>
    </section>`;
  $('#submitExamBtn').onclick = () => submitExam(false);
}

function paintExam() {
  const q = EXAM.qs[EXAM.idx];
  const sel = EXAM.answers[q.id];
  const isLast = EXAM.idx === EXAM.qs.length - 1;

  $('#qCard').innerHTML = `
    <div class="q-top"><span class="tag accent">Question ${EXAM.idx + 1} of ${EXAM.qs.length}</span><span class="tag">${q.marks} mark(s)</span></div>
    <h3 class="q-text">${esc(q.question_text)}</h3>
    <div class="options">${['A', 'B', 'C', 'D'].map(L => `
      <button class="option ${sel === L ? 'selected' : ''}" data-letter="${L}"><b>${L}</b> ${esc(q[`option_${L.toLowerCase()}`])}</button>`).join('')}
    </div>
    <div class="q-actions">
      <button class="btn ghost" id="prevQ" ${EXAM.idx === 0 ? 'disabled' : ''}>← Previous</button>
      <button class="btn ghost" id="markQ">${EXAM.marked.has(q.id) ? 'Unmark review' : 'Mark for review'}</button>
      <button class="btn primary" id="nextQ">${isLast ? 'Finish exam' : 'Next →'}</button>
    </div>`;

  $('#qCard').querySelectorAll('.option').forEach(b => b.onclick = () => {
    EXAM.answers[q.id] = b.dataset.letter;
    paintExam();
  });
  $('#prevQ').onclick = () => { EXAM.idx--; paintExam(); };
  $('#nextQ').onclick = () => { if (!isLast) { EXAM.idx++; paintExam(); } else submitExam(false); };
  $('#markQ').onclick = () => {
    EXAM.marked.has(q.id) ? EXAM.marked.delete(q.id) : EXAM.marked.add(q.id);
    paintExam();
  };

  $('#qNav').innerHTML = EXAM.qs.map((x, i) => {
    const cls = [i === EXAM.idx ? 'current' : '', EXAM.answers[x.id] ? 'answered' : '', EXAM.marked.has(x.id) ? 'marked' : ''].join(' ');
    return `<button class="nav-btn ${cls}" data-i="${i}">${i + 1}</button>`;
  }).join('');
  $('#qNav').querySelectorAll('button').forEach(b => b.onclick = () => { EXAM.idx = +b.dataset.i; paintExam(); });

  $('#progressTxt').textContent = `${Object.keys(EXAM.answers).length} of ${EXAM.qs.length} answered`;
}

function tick() {
  const el = $('#timer');
  if (!el || !EXAM) { clearInterval(examTimer); return; }
  const left = Math.max(0, EXAM.endAt - Date.now());
  const s = Math.floor(left / 1000);
  el.textContent = `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
  el.classList.toggle('warn', s < 300);
  if (left <= 0) {
    clearInterval(examTimer);
    toast('Time is up! Submitting your answers…', false);
    submitExam(true);
  }
}

async function submitExam(auto) {
  const unanswered = EXAM.qs.length - Object.keys(EXAM.answers).length;
  if (!auto) {
    const msg = unanswered
      ? `You have ${unanswered} unanswered question(s). Submit anyway?`
      : 'Submit your exam now?';
    if (!confirm(msg)) return;
  }
  clearInterval(examTimer);
  try {
    const res = await api(`/api/student/exams/${EXAM.exam.id}/submit`, 'POST', { answers: EXAM.answers });
    EXAM = null;
    toast(`Submitted! Score ${res.score}/${res.total}`);
    renderReview(res);
  } catch (err) {
    toast(err.message, false);
  }
}

// ---------- Faculty views ----------
async function fcDashboard() {
  const [o, exams] = await Promise.all([api('/api/faculty/overview'), api('/api/faculty/exams')]);
  main.innerHTML = `${header(`Welcome, ${ME.name}`, 'Your teaching and assessment overview.')}
    <section class="stats">
      ${stat('Exams', o.exams)}${stat('Questions', o.questions)}${stat('Attempts', o.attempts)}
      ${stat('Class average', o.avg_percent + '%')}${stat('Pass rate', o.pass_rate + '%')}
    </section>
    <h2>Recent exams</h2>${examTable(exams.slice(0, 6))}`;
}

async function fcCreate() {
  const exams = await api('/api/faculty/exams');
  main.innerHTML = header('Exam Creation', 'Schedule an exam, then add questions in the Question Bank or with the AI Studio.') + `
    <form id="examForm" class="card form-grid tilt">
      <label>Title<input name="title" required placeholder="e.g. Linear Algebra Midterm"></label>
      <label>Subject<input name="subject" required placeholder="e.g. Mathematics"></label>
      <label>Date &amp; time<input name="starts_at" type="datetime-local" required></label>
      <label>Duration (minutes)<input name="duration_minutes" type="number" min="5" value="60" required></label>
      <label class="check"><input type="checkbox" name="published"> Publish to students now</label>
      <button class="btn primary">Create exam</button>
    </form>
    <h2>Your exams</h2>${examTable(exams)}`;

  $('#examForm').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await api('/api/faculty/exams', 'POST', {
        title: f.title, subject: f.subject, starts_at: f.starts_at,
        duration_minutes: +f.duration_minutes, published: !!f.published
      });
      toast('Exam created');
      go('create');
    } catch (err) { toast(err.message, false); }
  };
}

async function fcBank() {
  const exams = await api('/api/faculty/exams');
  if (!exams.length) return noExams();
  main.innerHTML = header('Question Bank', 'Review, add and remove questions for each exam.') + `
    <div class="toolbar"><label>Exam&nbsp;<select id="bankExam">${optionsFor(exams, lastExam || exams[0].id)}</select></label></div>
    <div id="qList"></div>
    <h2>Add a question manually</h2>
    <form id="qForm" class="card form-grid tilt">
      <label class="wide">Question<textarea name="question_text" required rows="2"></textarea></label>
      ${['A', 'B', 'C', 'D'].map(L => `<label>Option ${L}<input name="option_${L.toLowerCase()}" required></label>`).join('')}
      <label>Correct option<select name="correct_option">${['A', 'B', 'C', 'D'].map(L => `<option>${L}</option>`).join('')}</select></label>
      <label>Marks<input name="marks" type="number" min="1" value="1"></label>
      <label>Topic<input name="topic"></label>
      <label class="wide">Explanation<input name="explanation"></label>
      <button class="btn primary">Add question</button>
    </form>`;

  const loadQs = async () => {
    lastExam = $('#bankExam').value;
    const qs = await api(`/api/faculty/exams/${lastExam}/questions`);
    $('#qList').innerHTML = qs.map((q, i) => `<article class="card review-item">
      <p><b>Q${i + 1}.</b> ${esc(q.question_text)}</p>
      <p class="muted">Correct: ${q.correct_option} · ${q.marks} mark(s) ${q.topic ? '· ' + esc(q.topic) : ''}</p>
      <button class="btn danger small" data-act="delQ" data-id="${q.id}">Delete</button>
    </article>`).join('') || '<p class="muted">No questions in this exam yet.</p>';
  };
  $('#bankExam').onchange = loadQs;

  $('#qForm').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    try {
      await api(`/api/faculty/exams/${$('#bankExam').value}/questions`, 'POST', { questions: [f], topic: f.topic });
      toast('Question added');
      e.target.reset();
      loadQs();
    } catch (err) { toast(err.message, false); }
  };
  loadQs();
}

async function fcStudio() {
  const exams = await api('/api/faculty/exams');
  if (!exams.length) return noExams();
  let drafts = [];
  main.innerHTML = header('AI Question Studio', 'Describe a topic and Gemini drafts multiple-choice questions for you to review.') + `
    <form id="aiForm" class="card form-grid tilt">
      <label>Save to exam<select id="aiExam">${optionsFor(exams, exams[0].id)}</select></label>
      <label>Topic<input id="aiTopic" required placeholder="e.g. Eigenvalues of orthogonal matrices"></label>
      <label>Difficulty<select id="aiDiff"><option>Easy</option><option selected>Medium</option><option>Hard</option></select></label>
      <label>Number of questions<input id="aiCount" type="number" min="1" max="20" value="5"></label>
      <button class="btn primary" id="genBtn">✨ Generate with AI</button>
    </form>
    <div id="aiPreview"></div>`;

  const renderDrafts = () => {
    $('#aiPreview').innerHTML = drafts.length
      ? `<h2>Review drafts (${drafts.length})</h2>` + drafts.map((q, i) => `<article class="card review-item">
          <p><b>Q${i + 1}.</b> ${esc(q.question_text)}</p>
          <ul class="review-opts">${['A', 'B', 'C', 'D'].map(L =>
            `<li class="${L === q.correct_option ? 'right' : ''}">${L}. ${esc(q[`option_${L.toLowerCase()}`])}</li>`).join('')}</ul>
          <p class="explain">💡 ${esc(q.explanation)}</p>
        </article>`).join('') + '<button class="btn primary" id="saveDrafts">Save all to selected exam</button>'
      : '';
    const sb = $('#saveDrafts');
    if (sb) sb.onclick = async () => {
      try {
        await api(`/api/faculty/exams/${$('#aiExam').value}/questions`, 'POST', { questions: drafts, topic: $('#aiTopic').value });
        toast(`Saved ${drafts.length} questions`);
        drafts = [];
        renderDrafts();
      } catch (err) { toast(err.message, false); }
    };
  };

  $('#aiForm').onsubmit = async e => {
    e.preventDefault();
    const btn = $('#genBtn');
    btn.disabled = true;
    btn.textContent = 'Generating…';
    try {
      const r = await api('/api/faculty/ai/generate', 'POST', {
        topic: $('#aiTopic').value, difficulty: $('#aiDiff').value, count: +$('#aiCount').value
      });
      drafts = r.questions;
      renderDrafts();
    } catch (err) {
      toast(err.message, false);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Generate with AI';
    }
  };
}

async function fcEvaluate() {
  const exams = await api('/api/faculty/exams');
  if (!exams.length) return noExams();
  main.innerHTML = header('Student Evaluation', 'See how each student performed in an exam.') + `
    <div class="toolbar"><label>Exam&nbsp;<select id="evExam">${optionsFor(exams, exams[0].id)}</select></label></div>
    <div id="evBody"></div>`;

  const load = async () => {
    const rows = await api(`/api/faculty/exams/${$('#evExam').value}/results`);
    const n = rows.length;
    const passed = rows.filter(r => r.percent >= PASS).length;
    const avg = n ? (rows.reduce((s, r) => s + r.percent, 0) / n).toFixed(1) + '%' : '—';
    $('#evBody').innerHTML = `
      <section class="stats">${stat('Students', n)}${stat('Passed', passed)}${stat('Average', avg)}</section>
      <div class="card table-wrap"><table>
        <thead><tr><th>Student</th><th>Email</th><th>Score</th><th>Percent</th><th>Result</th><th>Submitted</th></tr></thead>
        <tbody>${rows.map(r => `<tr>
          <td>${esc(r.full_name)}</td><td>${esc(r.email)}</td><td>${r.score}/${r.total}</td><td>${r.percent}%</td>
          <td><span class="tag ${r.percent >= PASS ? 'ok' : 'bad'}">${r.percent >= PASS ? 'Pass' : 'Fail'}</span></td>
          <td>${fmt(r.submitted_at)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No submissions yet.</td></tr>'}
        </tbody></table></div>`;
  };
  $('#evExam').onchange = load;
  load();
}

async function fcReports() {
  const [o, exams] = await Promise.all([api('/api/faculty/overview'), api('/api/faculty/exams')]);
  const advice = o.attempts
    ? (o.pass_rate < 60
      ? 'Pass rate is below 60%. Review the questions students missed most, or adjust difficulty.'
      : 'Students are performing well. Keep the current difficulty balance.')
    : 'Insights appear once students submit exams.';
  main.innerHTML = header('Report Analytics', 'Performance across all your exams.') + `
    <section class="stats">
      ${stat('Attempts', o.attempts)}${stat('Average', o.avg_percent + '%')}
      ${stat('Highest', o.highest + '%')}${stat('Lowest', o.lowest + '%')}${stat('Pass rate', o.pass_rate + '%')}
    </section>
    <div class="card"><h3>Average score per exam</h3><div class="bars">
      ${exams.map(e => `<div class="bar-wrap" title="${esc(e.title)}">
        <div class="bar" style="height:${Math.max(4, e.avg_percent || 0)}%"></div>
        <small>${esc(e.title.slice(0, 12))}</small></div>`).join('') || '<p class="muted">No data yet.</p>'}
    </div></div>
    <div class="card"><h3>AI insight</h3><p>${advice}</p></div>`;
}

async function profileView() {
  main.innerHTML = header('Profile', 'Your account details.') + `
    <div class="card tilt">
      <p><b>Name:</b> ${esc(ME.name)}</p>
      <p><b>Email:</b> ${esc(ME.email)}</p>
      <p><b>Role:</b> ${esc(ME.role)}</p>
      <button class="btn danger" data-act="logout">Sign out</button>
    </div>`;
}

// ---------- Router ----------
// ---------- Faculty: Student AI Report (pie charts) ----------
function pieSvg(slices, size = 200) {
  const total = slices.reduce((s, x) => s + x.value, 0);
  if (!total) return '<p class="muted">No data yet.</p>';
  const r = size / 2;
  let angle = -Math.PI / 2;
  let paths = '';
  slices.forEach(s => {
    if (!s.value) return;
    const frac = s.value / total;
    if (frac >= 1) {
      paths += `<circle cx="${r}" cy="${r}" r="${r}" fill="${s.color}" stroke="#1e1b18" stroke-width="2"/>`;
      return;
    }
    const next = angle + frac * 2 * Math.PI;
    const x1 = r + r * Math.cos(angle), y1 = r + r * Math.sin(angle);
    const x2 = r + r * Math.cos(next), y2 = r + r * Math.sin(next);
    const large = frac > 0.5 ? 1 : 0;
    paths += `<path d="M${r},${r} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z"
      fill="${s.color}" stroke="#1e1b18" stroke-width="2"><title>${esc(s.label)}: ${s.value}</title></path>`;
    angle = next;
  });
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img">${paths}</svg>`;
}

function pieLegend(slices) {
  return `<ul>${slices.map(s =>
    `<li><span class="sw" style="background:${s.color}"></span>${esc(s.label)}: <b>${s.value}</b></li>`).join('')}</ul>`;
}

async function fcStudentAI() {
  const students = await api('/api/faculty/students');
  if (!students.length) {
    main.innerHTML = header('Student AI Report', '') + '<p class="muted">No student has submitted an exam yet.</p>';
    return;
  }
  main.innerHTML = header('Student AI Report', 'Choose a student to see a pie-chart report of their performance.') + `
    <div class="toolbar"><label>Student&nbsp;<select id="anStudent">${students.map(s =>
      `<option value="${s.id}">${esc(s.full_name)} (${esc(s.email)})</option>`).join('')}</select></label></div>
    <div id="anBody"></div>`;

  const load = async () => {
    $('#anBody').innerHTML = '<p class="muted">Building report…</p>';
    try {
      const d = await api(`/api/faculty/students/${$('#anStudent').value}/analytics`);
      const avg = d.exams.reduce((s, e) => s + e.percent, 0) / d.exams.length;
      const overall = [
        { label: 'Correct', value: d.pie.correct, color: '#34d399' },
        { label: 'Wrong', value: d.pie.wrong, color: '#f87171' },
        { label: 'Unanswered', value: d.pie.skipped, color: '#fbbf24' },
      ];
      $('#anBody').innerHTML = `
        <section class="stats">
          ${stat('Exams taken', d.exams.length)}
          ${stat('Average score', avg.toFixed(1) + '%')}
          ${stat('Correct answers', d.pie.correct)}
        </section>
        <div class="grid2">
          <article class="card">
            <h3>Overall answer breakdown</h3>
            <div class="pie-row">${pieSvg(overall)}${pieLegend(overall)}</div>
          </article>
          <article class="card">
            <h3>AI insights</h3>
            <ul class="insight-list">${d.insights.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
          </article>
        </div>
        <h2>Exam by exam</h2>
        <section class="grid">${d.exams.map(e => {
          const slices = [
            { label: 'Correct', value: e.correct, color: '#34d399' },
            { label: 'Wrong', value: e.wrong, color: '#f87171' },
            { label: 'Unanswered', value: e.skipped, color: '#fbbf24' },
          ];
          return `<article class="card">
            <h3>${esc(e.title)}</h3>
            <p class="muted">${esc(e.subject)} · Score ${e.percent}%</p>
            <div class="pie-row">${pieSvg(slices, 150)}${pieLegend(slices)}</div>
          </article>`;
        }).join('')}</section>
        <h2>Topic accuracy</h2>
        <section class="card">${d.topics.map(t => `
          <div class="topic-row">
            <div>${esc(t.topic)} <span class="muted">${t.correct}/${t.total} correct (${t.accuracy}%)</span></div>
            <div class="topic-bar"><div style="width:${t.accuracy}%"></div></div>
          </div>`).join('') || '<p class="muted">No topic data yet.</p>'}
        </section>`;
    } catch (err) {
      $('#anBody').innerHTML = `<p class="error">${esc(err.message)}</p>`;
    }
  };

  $('#anStudent').onchange = load;
  load();
}
// ---------- Faculty: PDF Question Creator ----------
async function fcPdf() {
  const exams = await api('/api/faculty/exams');
  if (!exams.length) return noExams();
  let file = null;
  let drafts = [];

  main.innerHTML = header('PDF Question Creator', 'Upload lecture notes or a textbook chapter. AI reads it and writes questions from its content.') + `
    <section class="card">
      <h3>1. Upload your PDF</h3>
      <input id="pdfFile" type="file" accept="application/pdf">
      <p class="muted">Maximum size 12 MB. Text-based PDFs work best.</p>
    </section>
    <section class="card" id="pdfOptions" style="display:none">
      <h3>2. How many questions should AI create?</h3>
      <form id="pdfForm" class="form-grid">
        <label>Number of questions<input id="pdfCount" type="number" min="1" max="20" value="5" required></label>
        <label>Difficulty<select id="pdfDiff"><option>Easy</option><option selected>Medium</option><option>Hard</option></select></label>
        <label class="wide">Save to exam<select id="pdfExam">${optionsFor(exams, exams[0].id)}</select></label>
        <button class="btn primary" id="pdfGo">✨ Generate from PDF</button>
      </form>
    </section>
    <div id="pdfPreview"></div>`;

  const renderDrafts = () => {
    $('#pdfPreview').innerHTML = drafts.length
      ? `<h2>Review drafts (${drafts.length})</h2>` + drafts.map((q, i) => `<article class="card review-item">
          <p><b>Q${i + 1}.</b> ${esc(q.question_text)}</p>
          <ul class="review-opts">${['A', 'B', 'C', 'D'].map(L =>
            `<li class="${L === q.correct_option ? 'right' : ''}">${L}. ${esc(q[`option_${L.toLowerCase()}`])}</li>`).join('')}</ul>
          <p class="explain">💡 ${esc(q.explanation)}</p>
        </article>`).join('') + '<button class="btn primary" id="pdfSave">Save all to selected exam</button>'
      : '';
    const sb = $('#pdfSave');
    if (sb) sb.onclick = async () => {
      try {
        await api(`/api/faculty/exams/${$('#pdfExam').value}/questions`, 'POST',
          { questions: drafts, topic: file ? file.name : '' });
        toast(`Saved ${drafts.length} questions`);
        drafts = [];
        renderDrafts();
      } catch (err) { toast(err.message, false); }
    };
  };

  $('#pdfFile').onchange = e => {
    file = e.target.files[0] || null;
    drafts = [];
    renderDrafts();
    $('#pdfOptions').style.display = file ? 'block' : 'none';
    if (file) toast(`Ready: ${file.name}`);
  };

  $('#pdfForm').onsubmit = async e => {
    e.preventDefault();
    if (!file) return toast('Choose a PDF first', false);
    const btn = $('#pdfGo');
    btn.disabled = true;
    btn.textContent = 'Reading PDF…';
    try {
      const body = new FormData();
      body.append('pdf', file);
      body.append('count', $('#pdfCount').value);
      body.append('difficulty', $('#pdfDiff').value);
      const res = await fetch('/api/faculty/ai/pdf-generate', { method: 'POST', body });
      if (res.status === 401) { location.href = '/'; return; }
      let data = {};
      try { data = await res.json(); } catch (_) {}
      if (!res.ok) {
        throw new Error(data.error || (res.status === 413 ? 'PDF is too large (max 12 MB)' : 'Request failed'));
      }
      drafts = data.questions;
      renderDrafts();
      toast(`Created ${drafts.length} questions`);
    } catch (err) {
      toast(err.message, false);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Generate from PDF';
    }
  };
}
// ---------- Student: Learning Games ----------
const GAME_BANK = {
  'Mathematics': [
    { q: 'What is the derivative of x²?', o: ['x', '2x', 'x²', '2'], a: 1, e: 'Power rule: the derivative of xⁿ is n·xⁿ⁻¹, so x² becomes 2x.' },
    { q: 'What is the determinant of [[2, 1], [1, 2]]?', o: ['3', '4', '5', '1'], a: 0, e: 'For a 2×2 matrix: ad − bc = 2·2 − 1·1 = 3.' },
    { q: 'What is the sum of the angles in a triangle?', o: ['90°', '180°', '270°', '360°'], a: 1, e: 'The interior angles of every triangle add up to 180°.' },
    { q: 'If an eigenvalue of A is 2, what is the matching eigenvalue of 3A?', o: ['2', '3', '5', '6'], a: 3, e: 'Multiplying a matrix by 3 multiplies its eigenvalues by 3: 3 × 2 = 6.' }
  ],
  'Computer Science': [
    { q: 'What is the time complexity of binary search?', o: ['O(n)', 'O(log n)', 'O(n²)', 'O(1)'], a: 1, e: 'Binary search halves the search range at every step.' },
    { q: 'Which data structure follows Last In, First Out?', o: ['Queue', 'Stack', 'Tree', 'Graph'], a: 1, e: 'A stack adds and removes items at the same end.' },
    { q: 'What does SQL stand for?', o: ['Structured Query Language', 'Simple Question Logic', 'System Query Level', 'Stored Question List'], a: 0, e: 'SQL is the language used to query relational databases.' },
    { q: 'Which key uniquely identifies each row in a table?', o: ['Foreign key', 'Primary key', 'Index', 'Alias'], a: 1, e: 'A primary key is unique for every row and cannot be empty.' }
  ],
  'Artificial Intelligence': [
    { q: 'What does a neural network change during training?', o: ['Its inputs', 'Its weights', 'Its layer names', 'Its dataset'], a: 1, e: 'Training adjusts the weights to reduce error (backpropagation).' },
    { q: 'What is overfitting?', o: ['Learning the training data so closely that it fails on new data', 'Training too quickly', 'Using too little memory', 'Having too many outputs'], a: 0, e: 'An overfitted model memorises details and noise instead of general patterns.' },
    { q: 'Which type of learning uses labelled examples?', o: ['Supervised learning', 'Unsupervised learning', 'Reinforcement learning', 'Random learning'], a: 0, e: 'Supervised learning trains on inputs paired with correct answers.' },
    { q: 'What does "LLM" stand for?', o: ['Large Language Model', 'Linear Logic Method', 'Live Learning Module', 'Long Loop Mechanism'], a: 0, e: 'A Large Language Model is trained on huge amounts of text to generate language.' }
  ],
  'Physics': [
    { q: 'What is the SI unit of force?', o: ['Joule', 'Newton', 'Watt', 'Pascal'], a: 1, e: 'Force = mass × acceleration, measured in newtons (N).' },
    { q: 'What is the approximate speed of light in a vacuum?', o: ['3 × 10⁶ m/s', '3 × 10⁸ m/s', '3 × 10¹⁰ m/s', '3 × 10⁴ m/s'], a: 1, e: 'About 300,000 km per second, or 3 × 10⁸ m/s.' }
  ]
};

const WORD_PUZZLES = [
  { w: 'ALGORITHM', h: 'A step-by-step procedure for solving a problem' },
  { w: 'VARIABLE', h: 'A named place that stores a value' },
  { w: 'MATRIX', h: 'A rectangular grid of numbers' },
  { w: 'DATABASE', h: 'An organised store of data' },
  { w: 'GRADIENT', h: 'Direction of steepest increase, used to train models' }
];

let gameTimer = null;

const shuffle = arr => [...arr].sort(() => Math.random() - 0.5);

function scramble(word) {
  let s;
  do { s = shuffle(word.split('')).join(''); } while (s === word);
  return s;
}

function stGames() {
  clearInterval(gameTimer);
  main.innerHTML = header('Learning Games', 'Sharpen your knowledge with quizzes and word puzzles.') + `
    <div class="toolbar">
      <button class="btn primary" id="gQuiz">Quiz Challenge</button>
      <button class="btn" id="gPuzzle">Word Puzzle</button>
    </div>
    <div id="gameArea"></div>`;
  $('#gQuiz').onclick = quizSetup;
  $('#gPuzzle').onclick = puzzleStart;
  quizSetup();
}

function quizSetup() {
  clearInterval(gameTimer);
  $('#gameArea').innerHTML = `
    <section class="card">
      <h3>Choose a subject</h3>
      <div class="toolbar">${Object.keys(GAME_BANK).map(s =>
        `<button class="btn ghost" data-subject="${esc(s)}">${esc(s)}</button>`).join(' ')}</div>
      <p class="muted">Each question has 20 seconds. Answer quickly to earn bonus points.</p>
    </section>`;
  $('#gameArea').querySelectorAll('[data-subject]').forEach(b =>
    b.onclick = () => quizStart(b.dataset.subject));
}

function quizStart(subject) {
  clearInterval(gameTimer);
  const qs = shuffle(GAME_BANK[subject]);
  let i = 0, score = 0, streak = 0, bestStreak = 0, left = 20, answered = false;

  const updateTimer = () => { const t = $('#gTimer'); if (t) t.textContent = left + 's'; };

  const startClock = () => {
    clearInterval(gameTimer);
    left = 20;
    updateTimer();
    gameTimer = setInterval(() => {
      if (!$('#gTimer')) { clearInterval(gameTimer); return; }
      left--;
      updateTimer();
      if (left <= 0) answer(-1);
    }, 1000);
  };

  const finish = () => {
    clearInterval(gameTimer);
    $('#gameArea').innerHTML = `
      <section class="card center">
        <h2>Quiz complete</h2>
        <p>${esc(subject)} · Score <b>${score}</b></p>
        <p class="muted">Best streak: ${bestStreak}</p>
        <div class="toolbar">
          <button class="btn primary" id="gAgain">Play again</button>
          <button class="btn ghost" id="gSubjects">Another subject</button>
        </div>
      </section>`;
    $('#gAgain').onclick = () => quizStart(subject);
    $('#gSubjects').onclick = quizSetup;
  };

  const showQuestion = () => {
    if (i >= qs.length) return finish();
    const q = qs[i];
    answered = false;
    $('#gameArea').innerHTML = `
      <section class="card">
        <div class="q-top">
          <span class="tag accent">${esc(subject)}</span>
          <span class="tag">Question ${i + 1} of ${qs.length}</span>
          <span class="tag ok">Score ${score}</span>
          <span class="tag warn">Streak ${streak}</span>
          <span class="timer" id="gTimer">20s</span>
        </div>
        <h3 class="q-text">${esc(q.q)}</h3>
        <div class="options">${q.o.map((t, k) =>
          `<button class="option" data-k="${k}"><b>${'ABCD'[k]}</b> ${esc(t)}</button>`).join('')}</div>
        <p id="gFeedback" class="muted"></p>
        <button class="btn primary hidden" id="gNext">Next →</button>
      </section>`;
    $('#gameArea').querySelectorAll('.option').forEach(b =>
      b.onclick = () => answer(+b.dataset.k));
    $('#gNext').onclick = () => { i++; showQuestion(); };
    startClock();
  };

  const answer = k => {
    if (answered) return;
    answered = true;
    clearInterval(gameTimer);
    const q = qs[i];
    const ok = k === q.a;
    if (ok) {
      streak++;
      bestStreak = Math.max(bestStreak, streak);
      score += 10 + Math.ceil(left / 4) + Math.min(streak, 5);
    } else {
      streak = 0;
    }
    $('#gameArea').querySelectorAll('.option').forEach((b, n) => {
      b.disabled = true;
      if (n === q.a) b.style.background = 'rgba(52, 211, 153, .35)';
      else if (n === k) b.style.background = 'rgba(248, 113, 113, .35)';
    });
    const prefix = k === -1 ? "⏰ Time's up. " : ok ? '✅ Correct! ' : '❌ Not quite. ';
    $('#gFeedback').textContent = prefix + q.e;
    $('#gFeedback').className = '';
    $('#gNext').classList.remove('hidden');
    updateTimer();
  };

  showQuestion();
}

function puzzleStart() {
  clearInterval(gameTimer);
  let idx = 0, score = 0;

  const show = () => {
    if (idx >= WORD_PUZZLES.length) {
      $('#gameArea').innerHTML = `
        <section class="card center">
          <h2>Puzzles complete</h2>
          <p>Your score: <b>${score}</b> / ${WORD_PUZZLES.length * 10}</p>
          <button class="btn primary" id="gAgain">Play again</button>
        </section>`;
      $('#gAgain').onclick = puzzleStart;
      return;
    }
    const p = WORD_PUZZLES[idx];
    $('#gameArea').innerHTML = `
      <section class="card">
        <span class="tag accent">Puzzle ${idx + 1} of ${WORD_PUZZLES.length}</span>
        <h3>Unscramble the word</h3>
        <p class="q-text mono">${esc(scramble(p.w).split('').join(' '))}</p>
        <p class="muted">Hint: ${esc(p.h)}</p>
        <form id="gForm" class="chat-form">
          <input id="gIn" autocomplete="off" required placeholder="Type your answer">
          <button class="btn primary">Check</button>
        </form>
        <p id="gFeedback" class="muted"></p>
      </section>`;
    $('#gForm').onsubmit = e => {
      e.preventDefault();
      const guess = $('#gIn').value.trim().toUpperCase();
      if (guess === p.w) {
        score += 10;
        idx++;
        toast('Correct!');
        show();
      } else {
        $('#gFeedback').textContent = 'Not quite. Try again!';
      }
    };
  };

  show();
}
const VIEWS = {
  student: {
    dashboard: stDashboard, exams: stExams, calendar: stCalendar, results: stResults,
    analytics: stAnalytics,games: stGames,profile: profileView,answers: ansGen,
  },
  faculty: {
            dashboard: fcDashboard, create: fcCreate, bank: fcBank, studio: fcStudio, pdfai: fcPdf, studentai: fcStudentAI,evaluate: fcEvaluate, reports: fcReports, profile: profileView
  }
};

async function go(view) {
  clearInterval(examTimer);
  CURRENT = view;
  document.querySelectorAll('.nav-link').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  main.innerHTML = '<p class="muted">Loading…</p>';
  try {
    await VIEWS[ROLE][view]();
  } catch (err) {
    main.innerHTML = `<div class="card"><p class="error">${esc(err.message)}</p></div>`;
  }
}

const refresh = () => go(CURRENT);

async function doLogout() {
  await fetch('/api/logout', { method: 'POST' });
  location.href = '/';
}

const actions = {
  start: id => startExam(id),
  review: async id => renderReview(await api(`/api/student/results/${id}`)),
  logout: () => doLogout(),
  publish: async id => {
    const r = await api(`/api/faculty/exams/${id}/publish`, 'POST');
    toast(r.published ? 'Published to students' : 'Unpublished');
    refresh();
  },
  delExam: async id => {
    if (!confirm('Delete this exam, its questions and all results?')) return;
    await api(`/api/faculty/exams/${id}`, 'DELETE');
    toast('Exam deleted');
    refresh();
  },
  delQ: async id => {
    if (!confirm('Delete this question?')) return;
    await api(`/api/faculty/questions/${id}`, 'DELETE');
    toast('Question deleted');
    refresh();
  }
};

main.addEventListener('click', async e => {
  const actBtn = e.target.closest('[data-act]');
  if (actBtn) {
    try { await actions[actBtn.dataset.act](actBtn.dataset.id); }
    catch (err) { toast(err.message, false); }
    return;
  }
  const viewBtn = e.target.closest('[data-view]');
  if (viewBtn) go(viewBtn.dataset.view);
});

function buildNav() {
  $('#portalTag').textContent = ROLE === 'student' ? 'Student Portal' : 'Faculty Portal';
  $('#nav').innerHTML = NAV[ROLE].map(([id, label, icon]) =>
    `<button class="nav-link" data-view="${id}"><span>${icon}</span>${label}</button>`).join('');
  $('#nav').onclick = e => {
    const b = e.target.closest('[data-view]');
    if (b) go(b.dataset.view);
  };
}

(async function init() {
  try {
    ME = await api('/api/me');
  } catch (_) {
    return; // api() already redirects to login on 401
  }
  $('#whoName').textContent = ME.name;
  $('#whoEmail').textContent = ME.email;
  $('#logoutBtn').onclick = doLogout;
  buildNav();
  go('dashboard');
})();

function ansGen() {
  document.getElementById('main').innerHTML = `
  <div class="card">
    <h2>Answer Generator</h2>
    <p>Upload a PDF. Then ask a question about it, or generate exam questions from it.</p>
    <input type="file" id="ansPdf" accept="application/pdf">
    <button class="btn" id="ansUpload">Upload PDF</button>
    <div id="ansStatus"></div>
    <hr>
    <h3>Ask a question</h3>
    <textarea id="ansQ" rows="3" placeholder="Type your question about the PDF"></textarea>
    <button class="btn" id="ansAsk">Get Answer</button>
    <div id="ansOut" class="ans-out"></div>
    <hr>
    <h3>Generate exam questions</h3>
    <select id="ansKind">
      <option value="mcq">MCQ</option>
      <option value="short">Short answer</option>
      <option value="long">Long answer</option>
    </select>
    <input type="number" id="ansCount" value="5" min="1" max="20">
    <button class="btn" id="ansGen">Generate Questions</button>
    <div id="ansQs"></div>
  </div>`;
}

async function ansPost(url, body) {
  const isFile = body instanceof FormData;
  const r = await fetch(url, {
    method: 'POST',
    headers: isFile ? {} : { 'Content-Type': 'application/json' },
    body: isFile ? body : JSON.stringify(body),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || 'Request failed');
  return d;
}

document.addEventListener('click', async (e) => {
  const id = e.target.id;
  if (!['ansUpload', 'ansAsk', 'ansGen'].includes(id)) return;
  const box = (x) => document.getElementById(x);
  try {
    if (id === 'ansUpload') {
      const file = box('ansPdf').files[0];
      if (!file) throw new Error('Choose a PDF first.');
      box('ansStatus').textContent = 'Reading PDF... (this can take a minute)';
      const fd = new FormData();
      fd.append('pdf', file);
      const d = await ansPost('/api/student/answer/upload', fd);
      box('ansStatus').textContent = `Ready: ${d.name} (${d.chunks} parts)`;
    }
    if (id === 'ansAsk') {
      box('ansOut').textContent = 'Thinking...';
      const d = await ansPost('/api/student/answer/ask', { question: box('ansQ').value });
      box('ansOut').textContent = d.answer;
    }
    if (id === 'ansGen') {
      box('ansQs').textContent = 'Generating...';
      const d = await ansPost('/api/student/answer/generate', {
        kind: box('ansKind').value,
        count: Number(box('ansCount').value) || 5,
      });
      box('ansQs').innerHTML = d.questions.map((q, i) => `
        <div class="ans-q">
          <b>${i + 1}. ${esc(q.question)}</b>
          ${q.options && q.options.length ? '<ul>' + q.options.map(o => `<li>${esc(o)}</li>`).join('') + '</ul>' : ''}
          <div><i>Answer: ${esc(q.answer)}</i></div>
        </div>`).join('');
    }
  } catch (err) {
    alert(err.message);
  }
});
