// Hides the admin page from the public (Vercel Routing Middleware).
//
// When the ADMIN_GATE_KEY environment variable is set, /admin and its files answer
// 404 as if they did not exist. Open /admin?key=<ADMIN_GATE_KEY> once: that sets a
// cookie on this browser for 30 days and opens the page. The admin login (password)
// still applies after this; the gate only hides the page from people who guess /admin.
// When ADMIN_GATE_KEY is not set, the page stays reachable as before.

export const config = {
  matcher: ['/admin', '/admin.html', '/js/admin.js', '/css/admin.css'],
};

const COOKIE = 'mbs_admin_gate';
const MAX_AGE = 60 * 60 * 24 * 30;

const NOT_FOUND = `<!doctype html><html lang="th"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>ไม่พบหน้านี้</title></head><body style="font-family:system-ui,sans-serif;text-align:center;padding:4rem 1rem;color:#334">
<h1>404</h1><p>ไม่พบหน้านี้</p><p><a href="/">กลับหน้าแชท</a></p></body></html>`;

async function digest(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`mbs-admin-gate:${text}`));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return '';
}

// Lets the request continue to the static file (what next() from @vercel/functions returns).
const pass = () => new Response(null, { headers: { 'x-middleware-next': '1' } });

export default async function middleware(request) {
  const key = process.env.ADMIN_GATE_KEY;
  if (!key) return pass();

  const expected = await digest(key);
  const url = new URL(request.url);
  const given = url.searchParams.get('key');

  if (given !== null) {
    if (!sameText(await digest(given), expected)) return notFound();
    url.searchParams.delete('key');
    return new Response(null, {
      status: 302,
      headers: {
        Location: url.pathname + url.search,
        'Set-Cookie': `${COOKIE}=${expected}; Path=/; Max-Age=${MAX_AGE}; HttpOnly; Secure; SameSite=Strict`,
        'Cache-Control': 'no-store',
      },
    });
  }

  if (sameText(readCookie(request, COOKIE), expected)) return pass();
  return notFound();
}

function notFound() {
  return new Response(NOT_FOUND, {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });
}
