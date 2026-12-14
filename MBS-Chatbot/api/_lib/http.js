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
