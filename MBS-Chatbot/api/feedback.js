// POST /api/feedback  { id: "<chat_logs uuid>", value: 1 | -1 | 0 }
// Records 👍 (1), 👎 (-1) or clears the vote (0) for one answer.
import { rpc } from './_lib/supabase.js';
import { jsonBody, clientIp, rateLimiter } from './_lib/http.js';

// A person votes a few times a minute at most; more is a script.
const limited = rateLimiter({ limit: 30 });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Allow', 'POST');
    res.end(JSON.stringify({ error: 'method' }));
    return;
  }

  const body = jsonBody(req);
  const id = String(body.id || '');
  // Only the numbers 1, -1 and 0 (or the same as text, e.g. "1"); null, "" and other values are rejected.
  const raw = body.value;
  const value = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^-?[01]$/.test(raw) ? Number(raw) : NaN);
  if (!UUID.test(id) || ![1, -1, 0].includes(value)) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: 'invalid' }));
    return;
  }

  if (limited(clientIp(req))) {
    res.statusCode = 429;
    res.end(JSON.stringify({ error: 'busy' }));
    return;
  }

  try {
    const ok = await rpc('set_feedback', { p_log_id: id, p_value: value });
    res.statusCode = ok ? 200 : 404;
    res.end(JSON.stringify({ ok: Boolean(ok) }));
  } catch (err) {
    console.error('[feedback] failed:', err.message);
    res.statusCode = 500;
    res.end(JSON.stringify({ error: 'server' }));
  }
}
