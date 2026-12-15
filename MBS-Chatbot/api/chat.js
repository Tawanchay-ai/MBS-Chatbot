// POST /api/chat  { question: string, history?: [{ role, content }], session_id?: string }
// Streams newline-delimited JSON (one object per line):
//   { type: "step",  key: "router"|"docs"|"db"|"gate"|"answer" }
//   { type: "meta",  route, backends, evidence, gate }
//   { type: "delta", text }
//   { type: "log",   id }            id of the chat_logs row, used by /api/feedback
//   { type: "done" }
//   { type: "error", code: "busy"|"timeout"|"server" }
import { chatJSON, chatStream, embed } from './_lib/llm.js';
import { searchHandbook, queryTable, rpc } from './_lib/supabase.js';
import { planQuestion, searchTerms, buildApiPath, evidenceGate } from './_lib/plan.js';
import { ROUTER_SYSTEM, answerSystem, ABSTAIN_TEXT, CHAT_REPLIES, quickChatKind } from './_lib/prompts.js';
import { jsonBody, clientIp, rateLimiter } from './_lib/http.js';

const MAX_QUESTION = 500;
const MAX_HISTORY = 4;
const RATE_LIMIT = Number(process.env.RATE_LIMIT_PER_MIN || 8);
const MIN_DOC_SCORE = Number(process.env.MIN_DOC_SCORE || 0.71);
const LOGGING = process.env.CHAT_LOGGING !== 'off';
// Vercel ends the function at 60 s (vercel.json) without a word, and the question is never logged.
// Stopping a little earlier still tells the user and logs where the time went.
const TIMEOUT_MS = (Number(process.env.CHAT_TIMEOUT_SEC) || 50) * 1000;

// Best-effort per-IP limit (each serverless instance keeps its own counts; see rateLimiter).
const limited = rateLimiter({ limit: RATE_LIMIT });

// ---------- Cache for repeated questions (saves AI quota and time) ----------
// planCache:   question → Router plan        (only for questions without chat history)
// answerCache: question + plan → answer      (the answer depends only on the question and its evidence)
// Kept in memory per serverless instance; entries expire after CACHE_TTL_SEC (default 10 minutes).
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_SEC || 600) * 1000;
const CACHE_MAX = 500;
const planCache = new Map();
const answerCache = new Map();
const normalize = s => s.toLowerCase().replace(/[\s?？!.,"'“”]+/g, '');

function cacheGet(map, key) {
  if (!CACHE_TTL_MS) return undefined;
  const entry = map.get(key);
  if (!entry) return undefined;
  if (Date.now() - entry.at > CACHE_TTL_MS) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function cacheSet(map, key, value) {
  if (!CACHE_TTL_MS) return;
  if (map.size >= CACHE_MAX) map.delete(map.keys().next().value);
  map.set(key, { at: Date.now(), value });
}

function cleanHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_HISTORY)
    .map(m => ({ role: m.role, content: m.content.slice(0, 1000) }));
}

// Writes one row to chat_logs. Never blocks the answer on failure.
async function logChat(entry) {
  if (!LOGGING) return null;
  try {
    const id = await rpc('log_chat', {
      p_session_id: entry.sessionId,
      p_question: entry.question,
      p_route: entry.route,
      p_backends: entry.backends || [],
      p_gate_pass: entry.gatePass,
      p_evidence_count: entry.evidenceCount ?? 0,
      p_answer: entry.answer || null,
      p_latency_ms: entry.latencyMs,
      p_cached: entry.cached,
      p_error: entry.error || null,
      p_timings: entry.timings || null,
    });
    return typeof id === 'string' ? id : null;
  } catch (err) {
    console.error('[chat] logging failed:', err.message);
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Allow', 'POST');
    res.end('Method Not Allowed');
    return;
  }

  const body = jsonBody(req);
  const question = String(body.question || '').trim();
  if (!question || question.length > MAX_QUESTION) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'invalid_question' }));
    return;
  }
  const rawSession = String(body.session_id || '');
  const sessionId = /^[A-Za-z0-9-]{8,64}$/.test(rawSession) ? rawSession : null;

  if (limited(clientIp(req))) {
    res.statusCode = 429;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'busy' }));
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  const send = obj => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(obj)}\n`); };
  const startedAt = Date.now();
  // When the user presses stop, the browser drops the connection: cancel the AI answer too,
  // so it stops using quota for text nobody will read.
  const stop = new AbortController();
  res.on('close', () => { if (!res.writableEnded) stop.abort(); });
  // Every AI and database request gets this signal: it fires on stop or when TIMEOUT_MS runs out.
  // (A plain timer, cleared at the end: AbortSignal.timeout would not keep a stalled request's process alive.)
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException('chat time limit reached', 'TimeoutError')), TIMEOUT_MS);
  const signal = AbortSignal.any([stop.signal, deadline.signal]);
  let partial = '';
  let answerMeta = null;   // what the answer was built from, kept for the log if the user stops

  // Milliseconds spent in each step (router, docs, db, answer), logged to find what makes an answer slow.
  const timings = {};
  let running = '';
  async function timed(key, fn) {
    const t0 = Date.now();
    running = key;
    try { return await fn(); } finally { timings[key] = (timings[key] || 0) + (Date.now() - t0); }
  }
  // Logs the question with its timings (also to the function log, which keeps them when logging is off).
  function record(entry) {
    const latencyMs = Date.now() - startedAt;
    const steps = { ...timings, total: latencyMs };
    console.log(`[chat] ${entry.route} in ${latencyMs} ms`, JSON.stringify(steps));
    return logChat({ sessionId, question, cached: false, ...entry, latencyMs, timings: steps });
  }

  // Sends the answer's closing events and records the question in chat_logs.
  async function finish(meta, text, { cached = false } = {}) {
    if (text && cached) send({ type: 'delta', text });
    const id = await record({
      cached,
      route: meta.route,
      backends: meta.backends,
      gatePass: Boolean(meta.gate?.pass),
      evidenceCount: meta.evidence?.length || 0,
      answer: text,
    });
    if (id) send({ type: 'log', id });
    send({ type: 'done' });
  }

  // Greetings, thanks and "who are you": a fixed friendly reply, no search and no evidence.
  async function smallTalk(kind) {
    const meta = { route: 'chat', backends: [], evidence: [], gate: { pass: true, text: 'ทักทาย ไม่ต้องค้นข้อมูล' } };
    const text = CHAT_REPLIES[kind] || CHAT_REPLIES.greet;
    send({ type: 'meta', ...meta });
    send({ type: 'delta', text });
    await finish(meta, text);
  }

  try {
    // 0. Obvious small talk ("สวัสดี", "ขอบคุณครับ") skips the Router entirely.
    const quick = quickChatKind(question);
    if (quick) {
      await smallTalk(quick);
      return;
    }

    // 1. Router: choose the data sources
    send({ type: 'step', key: 'router' });
    const history = cleanHistory(body.history);
    const qKey = normalize(question);

    // A question asked without history always gets the same plan, so it can be reused.
    let plan = history.length ? undefined : cacheGet(planCache, qKey);
    const planFromCache = Boolean(plan);
    if (!plan) {
      const planText = await timed('router', () => chatJSON(ROUTER_SYSTEM, [...history, { role: 'user', content: question }], { signal }));
      plan = planQuestion(planText, question);
      // A fallback (unreadable Router reply) is not reused: the next ask gets a fresh Router call.
      if (!history.length && !plan.fallback) cacheSet(planCache, qKey, plan);
    }

    // Follow-up answers depend on the earlier messages, so only questions without history use the answer cache.
    const answerKey = history.length ? null : `${qKey}|${JSON.stringify(plan)}`;
    // "ตอบใหม่" (retry) sends fresh: true to skip the stored answer and write a new one.
    const cached = answerKey && !body.fresh ? cacheGet(answerCache, answerKey) : undefined;
    console.log('[chat] plan', JSON.stringify(plan), planFromCache ? '(plan cached)' : '', cached ? '(answer cached)' : '');
    if (cached) {
      send({ type: 'meta', ...cached.meta });
      await finish(cached.meta, cached.text, { cached: true });
      return;
    }

    if (plan.route === 'chat') {
      await smallTalk(plan.chatKind);
      return;
    }

    if (plan.route === 'abstain') {
      const meta = { route: 'abstain', backends: [], evidence: [], gate: { pass: false, text: 'เรื่องนี้อยู่นอกขอบเขตของระบบ' } };
      if (answerKey) cacheSet(answerCache, answerKey, { meta, text: ABSTAIN_TEXT });
      send({ type: 'meta', ...meta });
      send({ type: 'delta', text: ABSTAIN_TEXT });
      await finish(meta, ABSTAIN_TEXT);
      return;
    }

    // 2. Retrieve evidence. A failing source counts as "no evidence" while the other source can still answer;
    // if nothing passes the gate, the failure is reported as an error (step 3), never as "not in the data".
    let searchError = null;
    let docs = [];
    let rows = [];
    let apiTable = '';
    let truncated = false;   // a list query came back full: the table may hold more rows than were fetched
    // busyIsError: on quota or provider overload, say "busy" rather than "not found" without searching.
    // Off when table rows were already found, so the answer can still come from them.
    async function searchDocs(busyIsError) {
      send({ type: 'step', key: 'docs' });
      try {
        await timed('docs', async () => {
          // Embed the Router's keywords together with the original question, so details like "กี่วัน" are kept.
          const [vector] = await embed([`${plan.docQuery}\n${question}`], 'query', { signal });
          docs = await searchHandbook(vector, searchTerms(plan.docQuery), 6, { signal });
        });
      } catch (err) {
        if (signal.aborted) throw err;   // stopped or out of time: not "no evidence"
        console.error('[chat] handbook search failed:', err.message);
        searchError ||= err;
        if (busyIsError && (err.status === 429 || err.status === 503)) throw err;
      }
    }
    if (plan.needDoc) await searchDocs(true);
    if (plan.needApi) {
      send({ type: 'step', key: 'db' });
      let exact = false;   // a row matched every filter the Router gave
      const built = buildApiPath(plan.apiBackend, plan.apiFilters);
      if (built) {
        apiTable = built.table;
        try {
          rows = await timed('db', () => queryTable(built.path, { signal }));
          exact = rows.length > 0;
          truncated = built.listing && rows.length >= built.limit;
          // Wording in the question may not match the data (e.g. "เปิดเรียน" vs "เปิดภาคเรียน"):
          // retry without the text filters and let the answer step pick the right row.
          // Some tables skip the retry or keep a filter (looseRetry, keepOnRetry in plan.js).
          if (!exact) {
            const loose = buildApiPath(plan.apiBackend, plan.apiFilters, { textFilters: false });
            if (loose && loose.path !== built.path) {
              rows = await timed('db', () => queryTable(loose.path, { signal }));
              truncated = rows.length >= loose.limit;
            }
          }
        } catch (err) {
          if (signal.aborted) throw err;
          console.error('[chat] database query failed:', err.message);
          searchError ||= err;
        }
      }
      // Nothing in the table matched the question itself: the handbook may still cover it
      // (e.g. "สอบซ้อนติดต่อที่ไหน" is answered by the exam-conflict section, not by the contacts table).
      if (!exact && !plan.needDoc) {
        console.log('[chat] no exact table match, searching the handbook too');
        await searchDocs(rows.length === 0);
      }
    }

    // 3. Evidence Gate
    send({ type: 'step', key: 'gate' });
    const result = evidenceGate({
      route: plan.route, docs, rows, apiBackend: plan.apiBackend, apiTable, minDocScore: MIN_DOC_SCORE, truncated,
    });
    const meta = { route: result.route, backends: result.backends, evidence: result.evidence, gate: result.gate };
    answerMeta = meta;
    send({ type: 'meta', ...meta });

    if (!result.pass && searchError) {
      // A search failed: "not in the faculty's data" would be wrong, so tell the user to try again.
      const err = new Error(`search failed (${searchError.message})`);
      err.status = searchError.status;
      throw err;
    }
    if (!result.pass) {
      // Not cached: the data may be added soon, and this path costs little.
      send({ type: 'delta', text: ABSTAIN_TEXT });
      await finish(meta, ABSTAIN_TEXT);
      return;
    }

    // 4. Answer from the evidence only. Earlier messages are included so follow-ups
    // ("แล้วหอหญิงล่ะ") are understood; facts still come from the evidence alone.
    send({ type: 'step', key: 'answer' });
    const text = await timed('answer', () => chatStream(answerSystem(result.evidenceText), [...history, { role: 'user', content: question }], piece => {
      partial += piece;
      send({ type: 'delta', text: piece });
    }, { reasoning: plan.reasoning, signal }));
    if (text.trim() && answerKey) cacheSet(answerCache, answerKey, { meta, text });
    await finish(meta, text);
  } catch (err) {
    if (stop.signal.aborted) {
      // Stopped by the user: keep what was written, not an error.
      await record({
        route: 'stopped', backends: answerMeta?.backends || [],   // route "stopped", not counted as an error
        gatePass: Boolean(answerMeta?.gate?.pass), evidenceCount: answerMeta?.evidence?.length || 0, answer: partial,
      });
      return;
    }
    // 429 = our quota, 503 = the AI provider is overloaded: both clear up if the user waits a little.
    const timedOut = deadline.signal.aborted;
    const code = timedOut ? 'timeout' : err?.status === 429 || err?.status === 503 ? 'busy' : 'server';
    const detail = timedOut ? `still in "${running}" after ${TIMEOUT_MS / 1000} s` : String(err?.message || err);
    console.error('[chat] failed:', timedOut ? detail : err);
    // Text already written stays in the log (gate_pass false: an unfinished answer is not counted as answered).
    await record({
      route: 'error', backends: answerMeta?.backends || [], gatePass: false,
      evidenceCount: answerMeta?.evidence?.length || 0, answer: partial || null,
      error: `${code}: ${detail.slice(0, 200)}`,
    });
    send({ type: 'error', code });
  } finally {
    clearTimeout(timer);
    res.end();
  }
}
