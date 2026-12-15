// scripts/dev-server.mjs: the local test server serves the site's files and nothing outside it. No network.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createServer, siteHeaders } from '../scripts/dev-server.mjs';

let server, port;
before(async () => {
  server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
after(() => new Promise(r => server.close(r)));

// Raw request: the path is sent exactly as written (fetch would normalise "..").
const head = p => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port, path: p }, res => { res.resume(); res.on('end', () => resolve(res)); });
  req.setTimeout(3000, () => req.destroy(new Error(`no answer for ${p}`)));
  req.on('error', reject);
});
const get = async p => (await head(p)).statusCode;

describe('dev server', () => {
  test('serves the chat page', async () => {
    assert.equal(await get('/'), 200);
  });
  test('a broken %-escape is a 404, and the server keeps running', async () => {
    assert.equal(await get('/%E0'), 404);
    assert.equal(await get('/%'), 404);
    assert.equal(await get('/'), 200);
  });
  test('encoded ".." cannot reach files outside the site folder or server code', async () => {
    for (const p of ['/%2e%2e/supabase/admin.sql', '/%2e%2e%2fsupabase%2fadmin.sql', '/..%2f..%2fetc%2fpasswd',
      '/%2e%2e/MBS-Chatbot.html', '/api/_lib/llm.js', '/scripts/dev-server.mjs', '/.env.example']) {
      assert.equal(await get(p), 404, p);
    }
  });
  test('pages are sent with the same security headers as Vercel (vercel.json), CSP included', async () => {
    const res = await head('/');
    const csp = res.headers['content-security-policy'] || '';
    for (const part of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "frame-ancestors 'self'", "base-uri 'self'",
      'https://fonts.googleapis.com', 'https://fonts.gstatic.com', 'https://*.supabase.co']) {
      assert.ok(csp.includes(part), `CSP missing ${part}: ${csp}`);
    }
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    const admin = await head('/admin');
    assert.equal(admin.headers['x-robots-tag'], 'noindex, nofollow');
    assert.ok(admin.headers['content-security-policy']);
    assert.equal(siteHeaders('/js/app.js')['Content-Security-Policy'], csp);
  });
});
