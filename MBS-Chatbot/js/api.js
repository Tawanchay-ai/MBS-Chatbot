// Data layer. The UI only calls MbsAPI.ask().
//
// ask(question, { preset, history, signal, onPlan, onStep, onMeta, onDelta }) resolves to an answer:
// {
//   route: 'document' | 'api' | 'hybrid' | 'abstain',
//   backends: ['document', 'calendar', ...],
//   text: 'คำตอบเป็นข้อความธรรมดา'      // live mode (rendered escaped)
//   html: '<p>…</p>'                     // mock data only (trusted, written in data.js)
//   evidence: [{ kind: 'doc'|'api', id, title, snip?, json?, meta }],
//   gate: { pass: boolean, text: string },
// }
// onPlan(steps[]) gives the step labels so far; onStep(i) marks the step in progress.
// Live mode also calls onMeta(meta) once evidence is known and onDelta(text) for each piece of the answer.
(() => {
  const cfg = window.MBS_CONFIG;
  const D = window.MBS_DATA;
  const wait = ms => new Promise(r => setTimeout(r, ms));

  // ---------- Mock mode ----------
  function pickMock(text, preset) {
    if (preset) return preset;
    const t = text.replace(/\s+/g, '');
    for (const [key, re] of D.RULES) if (re.test(t)) return D.QA[key];
    return D.NOT_CONNECTED(text);
  }

  function stepsFor(answer) {
    return answer.route === 'api' ? D.STEPS.api(answer.backends[0]) : D.STEPS[answer.route]();
  }

  async function askMock(text, { preset, onPlan, onStep, signal }) {
    const answer = pickMock(text, preset);
    const steps = stepsFor(answer);
    onPlan(steps);
    for (let i = 0; i < steps.length; i++) {
      onStep(i);
      await wait(cfg.mockStepMs);
      if (signal && signal.aborted) throw new DOMException('stopped', 'AbortError');
    }
    return answer;
  }

  // ---------- Live mode: POST /api/chat, newline-delimited JSON stream ----------
  const STEP_LABELS = {
    router: 'ทำความเข้าใจคำถาม',
    docs: 'ค้นคู่มือการเรียน',
    db: 'ค้นฐานข้อมูล',
    gate: 'ตรวจแหล่งที่มา',
    answer: 'เขียนคำตอบ',
  };

  // Random ID per page load, used only to count how many people used the chat (no personal data).
  // The kiosk starts a new session for each visitor.
  const newId = () => ((window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  let SESSION_ID = newId();

  async function askLive(text, { history = [], fresh = false, onPlan, onStep, onMeta, onDelta, signal }) {
    const steps = [];
    let meta = { route: 'abstain', backends: [], evidence: [], gate: { pass: false, text: '' } };
    let answer = '';
    let logId = null;

    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: text, history, session_id: SESSION_ID, ...(fresh ? { fresh: true } : {}) }),
      signal, // the stop button aborts the request and the stream
    });
    if (res.status === 429) throw new Error('busy');
    if (!res.ok || !res.body) throw new Error('server');

    const handle = evt => {
      if (evt.type === 'step') {
        steps.push(STEP_LABELS[evt.key] || evt.key);
        onPlan(steps.slice());
        onStep(steps.length - 1);
      } else if (evt.type === 'meta') {
        meta = { route: evt.route, backends: evt.backends || [], evidence: evt.evidence || [], gate: evt.gate || meta.gate };
        if (onMeta) onMeta(meta);
      } else if (evt.type === 'delta') {
        answer += evt.text;
        if (onDelta) onDelta(evt.text, answer);
      } else if (evt.type === 'log') {
        logId = evt.id;
      } else if (evt.type === 'error') {
        throw new Error(evt.code === 'busy' || evt.code === 'timeout' ? evt.code : 'server');
      }
    };

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;
    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const evt = JSON.parse(line);
        if (evt.type === 'done') { finished = true; break; }
        handle(evt);
      }
    }
    // A stream cut off before "done", or a finished one with no text, is shown as an error, never as an empty answer.
    if (!finished || !answer.trim()) throw new Error('server');
    return { ...meta, text: answer, logId };
  }

  window.MbsAPI = {
    ask(text, opts) {
      return cfg.mode === 'live' ? askLive(text, opts) : askMock(text, opts);
    },
    newSession() {
      SESSION_ID = newId();
    },
    // Reopening a saved chat continues its original session.
    getSession() {
      return SESSION_ID;
    },
    setSession(id) {
      if (typeof id === 'string' && id) SESSION_ID = id;
    },
    // value: 1 = ตอบตรง, -1 = ไม่ตรง, 0 = ยกเลิก. Returns true when saved.
    async feedback(logId, value) {
      if (cfg.mode !== 'live' || !logId) return false;
      try {
        const res = await fetch('/api/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: logId, value }),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
  };
})();
