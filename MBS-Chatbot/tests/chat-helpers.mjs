// Shared helpers for the chat-*.test.mjs files: fake req/res, fake fetch responses. No network.
export const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

// A Response whose body is an SSE stream made of the given data payloads (strings or objects).
export function sse(payloads, { chunkSize = 0 } = {}) {
  const text = payloads.map(p => `data: ${typeof p === 'string' ? p : JSON.stringify(p)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  const parts = [];
  if (chunkSize) for (let i = 0; i < bytes.length; i += chunkSize) parts.push(bytes.slice(i, i + chunkSize));
  else parts.push(bytes);
  return new Response(new ReadableStream({
    start(c) { for (const p of parts) c.enqueue(p); c.close(); },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

export const openaiStreamBody = pieces => sse([
  ...pieces.map(t => ({ choices: [{ delta: { content: t } }] })),
  '[DONE]',
]);

export function fakeRes() {
  const res = { headers: {}, statusCode: 0, chunks: [], ended: false, writableEnded: false, destroyed: false, listeners: {} };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.write = s => { res.chunks.push(s); return true; };
  res.end = s => { if (s !== undefined) res.chunks.push(s); res.ended = true; res.writableEnded = true; };
  res.on = (event, fn) => { (res.listeners[event] ||= []).push(fn); return res; };
  // Simulates the browser dropping the connection (the stop button).
  res.disconnect = () => { res.destroyed = true; for (const fn of res.listeners.close || []) fn(); };
  Object.defineProperty(res, 'body', { get: () => res.chunks.join('') });
  Object.defineProperty(res, 'events', {
    get: () => res.body.split('\n').filter(Boolean).map(l => JSON.parse(l)),
  });
  return res;
}

export function fakeReq({ method = 'POST', body, ip = '9.9.9.9', headers = {} } = {}) {
  return { method, body, headers: { 'x-forwarded-for': ip, ...headers }, socket: { remoteAddress: '127.0.0.1' } };
}

// Sets env vars for the duration of a module import, then restores them.
export async function withEnv(env, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}
