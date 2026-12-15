// Request helpers shared by the API handlers.

// The JSON body as a plain object. Vercel parses JSON bodies itself; a text body is parsed here.
// Anything that is not a JSON object (bad JSON, an array, a number) becomes {}.
export function jsonBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = null; }
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

// The client's address for rate limits: the first entry of x-forwarded-for (Vercel sets it to the
// client's address; any later entries are proxies), else the socket's address.
export function clientIp(req) {
  const forwarded = String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket?.remoteAddress || 'unknown';
}

// Best-effort per-address limit: limited(ip) counts one request and says whether the address is over
// `limit` requests in the last `windowMs`. Each serverless instance keeps its own counts in memory.
// The table holds at most `max` addresses. When it is full, addresses idle for a whole window go first,
// then the least recently seen addresses that are not blocked, and blocked ones only as a last resort:
// a flood of new addresses cannot wipe out the block on an address that is over the limit.
export function rateLimiter({ limit, windowMs = 60_000, max = 5000, now = Date.now }) {
  const hits = new Map();   // address → request times in the window; Map order = least recently seen first
  function limited(ip) {
    const t = now();
    const recent = (hits.get(ip) || []).filter(x => t - x < windowMs);
    recent.push(t);
    hits.delete(ip);   // re-insert so this address becomes the most recently seen
    hits.set(ip, recent);
    if (hits.size > max) {
      for (const [key, times] of hits) if (t - times[times.length - 1] >= windowMs) hits.delete(key);
      for (const [key, times] of hits) { if (hits.size <= max) break; if (times.length <= limit) hits.delete(key); }
      for (const key of hits.keys()) { if (hits.size <= max) break; hits.delete(key); }
    }
    return recent.length > limit;
  }
  limited.size = () => hits.size;
  return limited;
}
