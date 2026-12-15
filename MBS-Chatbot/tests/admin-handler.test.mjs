// Exercises api/admin.js through its default handler with a stubbed global fetch.
// No network, no real credentials: SUPABASE_* are dummy values set for the test process only.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://stub.supabase.test';
process.env.SUPABASE_ANON_KEY = 'stub-anon-key';

const { default: handler } = await import('../api/admin.js');

const realFetch = globalThis.fetch;
const realError = console.error;
let calls;
let responder;

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

before(() => {
  console.error = () => {};
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    return responder(String(url), init);
  };
});
after(() => { globalThis.fetch = realFetch; console.error = realError; });
beforeEach(() => { calls = []; responder = () => { throw new Error('unexpected fetch'); }; });

async function call(body, { method = 'POST', token = 'tok', headers = {} } = {}) {
  const res = { headers: {}, statusCode: 0, body: '' };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.end = s => { res.body = s; };
  const req = { method, body, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, socket: { remoteAddress: '1.1.1.1' } };
  await handler(req, res);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

describe('request gating', () => {
  test('non-POST is 405 with Allow header', async () => {
    const r = await call({}, { method: 'GET' });
    assert.equal(r.status, 405);
    assert.equal(r.headers.Allow, 'POST');
    assert.equal(calls.length, 0);
  });
  test('responses are JSON and uncached', async () => {
    const r = await call({ action: 'schema' });
    assert.match(r.headers['Content-Type'], /application\/json/);
    assert.equal(r.headers['Cache-Control'], 'no-store');
  });
  test('unknown / missing / prototype action -> 400', async () => {
    for (const action of ['nope', '', undefined, 'constructor', 'toString', '__proto__']) {
      const r = await call({ action });
      assert.equal(r.status, 400, String(action));
      assert.equal(r.json.error, 'action');
    }
    assert.equal(calls.length, 0);
  });
  test('string body is parsed; garbage body gives action error', async () => {
    assert.equal((await call(JSON.stringify({ action: 'schema' }))).status, 200);
    assert.equal((await call('not json')).status, 400);
    assert.equal((await call(null)).status, 400);
  });
  test('protected actions without a bearer token -> 401, no fetch', async () => {
    for (const action of ['rows', 'insert', 'update', 'remove', 'docs', 'saveDoc', 'removeDoc', 'exportDocs', 'exportRows', 'stats', 'pdfUpload', 'draftRun']) {
      const r = await call({ action, table: 'contacts' }, { token: '' });
      assert.equal(r.status, 401, action);
      assert.equal(r.json.error, 'expired');
    }
    const r = await call({ action: 'rows', table: 'contacts' }, { token: '', headers: { authorization: 'Basic abc' } });
    assert.equal(r.status, 401);
    assert.equal(calls.length, 0);
  });
  test('schema returns TABLES (no db call)', async () => {
    const r = await call({ action: 'schema' }, { token: '' });
    assert.equal(r.status, 401); // schema is not public
  });
  test('schema with token lists tables', async () => {
    const r = await call({ action: 'schema' });
    assert.equal(r.status, 200);
    assert.ok(r.json.tables.contacts);
    assert.equal(calls.length, 0);
  });
});

describe('input validation (before any network call)', () => {
  test('rows/insert/update/remove reject unknown tables', async () => {
    for (const action of ['rows', 'insert', 'update', 'remove']) {
      for (const table of ['users', 'handbook_docs', '', undefined, 'constructor']) {
        const r = await call({ action, table, id: 1, row: {} });
        assert.equal(r.status, 400, `${action}/${table}`);
        assert.equal(r.json.error, 'invalid');
      }
    }
    assert.equal(calls.length, 0);
  });
  test('exportRows rejects unknown tables and bad page cursors', async () => {
    for (const table of ['users', 'handbook_docs', 'chat_logs', '', undefined, 'constructor']) {
      const r = await call({ action: 'exportRows', table });
      assert.equal(r.status, 400, String(table));
      assert.equal(r.json.error, 'invalid', String(table));
    }
    for (const after of [0, -5, 1.5, 'x', 'abc', [1]]) {
      const r = await call({ action: 'exportRows', table: 'contacts', after });
      assert.equal(r.status, 400, JSON.stringify(after));
      assert.equal(r.json.error, 'invalid', JSON.stringify(after));
    }
    assert.equal(calls.length, 0);
  });
  test('insert validates the row (missing required, bad types)', async () => {
    assert.equal((await call({ action: 'insert', table: 'contacts', row: {} })).status, 400);
    assert.equal((await call({ action: 'insert', table: 'contacts', row: { unit: 'u', email: 'bad' } })).status, 400);
    assert.equal(calls.length, 0);
  });
  test('update/remove reject bad ids', async () => {
    for (const bad of [0, -1, 1.5, 'x', null, undefined, true, [2], '2abc', '']) {
      assert.equal((await call({ action: 'update', table: 'contacts', id: bad, row: { phone: '1' } })).status, 400, `update ${bad}`);
      assert.equal((await call({ action: 'remove', table: 'contacts', id: bad })).status, 400, `remove ${bad}`);
    }
    assert.equal(calls.length, 0);
  });
  test('login requires email and password', async () => {
    const r = await call({ action: 'login', email: 'a@b.c' }, { token: '' });
    assert.equal(r.status, 400);
    assert.equal(calls.length, 0);
  });
  test('refresh without token -> 401 expired', async () => {
    const r = await call({ action: 'refresh' }, { token: '' });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'expired');
  });
  test('saveDoc validation', async () => {
    const bad = [
      [{ slug: '', content: 'x' }, /ชื่อเรื่อง/],
      [{ slug: 'a/b', content: 'x' }, /ใช้ได้เฉพาะ/],
      [{ slug: 'a', content: '   ' }, /ว่าง/],
      [{ slug: 'a', content: 'x'.repeat(200_001) }, /ยาวเกินไป/],
      [{ slug: 'a', content: '# T\n## H\n[กรอก: ชื่อ]' }, /กรอก/],
      [{ slug: 'a', content: 'x', id: 'abc' }, /รหัสแถว/],
    ];
    for (const [b, re] of bad) {
      const r = await call({ action: 'saveDoc', ...b });
      assert.equal(r.status, 400, JSON.stringify(b).slice(0, 40));
      assert.match(r.json.message, re);
    }
    assert.equal(calls.length, 0);
  });
  test('removeDoc / doc / revisions reject bad ids', async () => {
    for (const action of ['removeDoc', 'doc', 'revisions', 'draftRun', 'draftGet', 'draftDelete', 'pdfView']) {
      assert.equal((await call({ action, id: 'x' })).status, 400, action);
    }
    assert.equal((await call({ action: 'revision', revision_id: 0 })).status, 400);
    assert.equal(calls.length, 0);
  });
  test('pdfUpload validation', async () => {
    assert.equal((await call({ action: 'pdfUpload', name: 'a.txt', size: 10 })).status, 400);
    assert.equal((await call({ action: 'pdfUpload', name: 'a.pdf', size: 0 })).status, 400);
    assert.equal((await call({ action: 'pdfUpload', name: 'a.pdf', size: 'x' })).status, 400);
    const big = await call({ action: 'pdfUpload', name: 'a.PDF', size: 20 * 1024 * 1024 + 1 });
    assert.equal(big.status, 400);
    assert.match(big.json.message, /20 MB/);
    assert.equal(calls.length, 0);
  });
  test('draftRun: a PDF too big for the AI fails with a clear message, without calling the AI', async () => {
    const row = { id: 5, status: 'reading', pdf_name: 'big.pdf', pdf_path: '2026-01-01/123e4567-e89b-42d3-a456-426614174000.pdf', created_at: new Date().toISOString() };
    let saved;
    responder = (url, init) => {
      if (url.includes('/storage/v1/object/authenticated/')) {
        const big = Buffer.alloc(14 * 1024 * 1024 + 1, 0x20);
        big.write('%PDF-');
        return new Response(big, { status: 200 });
      }
      if (url.includes('handbook_drafts') && (init.method || 'GET') === 'GET') return json(200, [row]);
      if (url.includes('handbook_drafts') && init.method === 'PATCH') { saved = JSON.parse(init.body); return json(200, [{ ...row, ...saved }]); }
      throw new Error(`unexpected fetch ${url}`);
    };
    const r = await call({ action: 'draftRun', id: 5 });
    assert.equal(r.status, 200);
    assert.equal(r.json.draft.status, 'failed');
    assert.match(r.json.draft.error, /14 MB/);
    assert.equal(saved.status, 'failed');
    assert.ok(!calls.some(c => /openai|googleapis/.test(c.url)), 'AI must not be called');
  });
  test('draftCreate / pdfAttach reject paths that are not uploaded PDFs', async () => {
    for (const path of ['', '../x.pdf', '2026-01-01/not-a-uuid.pdf', '2026-01-01/' + 'a'.repeat(36) + '.exe']) {
      assert.equal((await call({ action: 'draftCreate', path })).status, 400, path);
      assert.equal((await call({ action: 'pdfAttach', id: 1, path })).status, 400, path);
    }
    assert.equal(calls.length, 0);
  });
});

describe('with stubbed Supabase', () => {
  test('rows builds a whitelisted query using the user token', async () => {
    responder = () => json(200, [{ id: 1 }]);
    const r = await call({ action: 'rows', table: 'contacts' }, { token: 'abc' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { rows: [{ id: 1 }] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://stub.supabase.test/rest/v1/contacts?select=*&order=unit.asc,id.asc&limit=1000');
    assert.equal(calls[0].headers.Authorization, 'Bearer abc');
    assert.equal(calls[0].headers.apikey, 'stub-anon-key');
  });
  test('insert sends only cleaned columns', async () => {
    responder = () => json(201, [{ id: 7, unit: 'U' }]);
    const r = await call({ action: 'insert', table: 'contacts', row: { unit: ' U ', id: 99, hack: 1 } });
    assert.equal(r.status, 200);
    assert.deepEqual(calls[0].body, { unit: 'U' });
    assert.equal(calls[0].method, 'POST');
  });
  test('insert with no returned row -> 403', async () => {
    responder = () => json(201, []);
    assert.equal((await call({ action: 'insert', table: 'contacts', row: { unit: 'U' } })).status, 403);
  });
  test('update patches by id and stamps updated_at; not found -> 404', async () => {
    responder = () => json(200, [{ id: 3 }]);
    const r = await call({ action: 'update', table: 'contacts', id: '3', row: { phone: '1' } });
    assert.equal(r.status, 200);
    assert.match(calls[0].url, /contacts\?id=eq\.3$/);
    assert.equal(calls[0].method, 'PATCH');
    assert.equal(calls[0].body.phone, '1');
    assert.ok(!Number.isNaN(Date.parse(calls[0].body.updated_at)));
    responder = () => json(200, []);
    assert.equal((await call({ action: 'update', table: 'contacts', id: 3, row: { phone: '1' } })).status, 404);
  });
  test('remove: deleted -> ok, none -> 404', async () => {
    responder = () => json(200, [{ id: 1 }]);
    assert.deepEqual((await call({ action: 'remove', table: 'contacts', id: 1 })).json, { ok: true });
    responder = () => json(200, []);
    assert.equal((await call({ action: 'remove', table: 'contacts', id: 1 })).status, 404);
  });
  test('Supabase 401 / PGRST301 -> 401 expired', async () => {
    responder = () => json(401, { message: 'JWT expired', code: 'PGRST301' });
    const r = await call({ action: 'rows', table: 'contacts' });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'expired');
  });
  test('Supabase 403 / 42501 -> 403 forbidden', async () => {
    responder = () => json(403, { message: 'denied', code: '42501' });
    const r = await call({ action: 'rows', table: 'contacts' });
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'forbidden');
  });
  test('Supabase 500 -> generic 500 without leaking detail', async () => {
    responder = () => json(500, { message: 'secret internals' });
    const r = await call({ action: 'rows', table: 'contacts' });
    assert.equal(r.status, 500);
    assert.ok(!r.body && !JSON.stringify(r.json).includes('secret internals'));
  });
  test('Supabase 429 -> 503 busy', async () => {
    responder = () => json(429, { message: 'quota' });
    const r = await call({ action: 'rows', table: 'contacts' });
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'busy');
  });
  test('login: wrong password (Supabase 400) -> 401 bad_login', async () => {
    responder = () => json(400, { error: 'invalid_grant' });
    const r = await call({ action: 'login', email: 'a@b.c', password: 'x' }, { token: '', headers: { 'x-forwarded-for': '9.9.9.1' } });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'bad_login');
    assert.match(calls[0].url, /\/auth\/v1\/token\?grant_type=password$/);
  });
  test('login: non-admin -> 403 not_admin; admin -> session payload', async () => {
    responder = url => url.includes('/auth/v1/') ? json(200, { access_token: 'A', refresh_token: 'R', expires_at: 123, user: { email: 'a@b.c' } }) : json(200, false);
    const hdr = { 'x-forwarded-for': '9.9.9.2' };
    const no = await call({ action: 'login', email: 'a@b.c', password: 'x' }, { token: '', headers: hdr });
    assert.equal(no.status, 403);
    assert.equal(no.json.error, 'not_admin');
    responder = url => url.includes('/auth/v1/') ? json(200, { access_token: 'A', refresh_token: 'R', expires_at: 123, user: { email: 'a@b.c' } }) : json(200, true);
    const ok = await call({ action: 'login', email: 'a@b.c', password: 'x' }, { token: '', headers: hdr });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.json, { access_token: 'A', refresh_token: 'R', expires_at: 123, email: 'a@b.c' });
  });
  test('login is rate limited to 10 per minute per IP', async () => {
    responder = () => json(400, {});
    const hdr = { 'x-forwarded-for': '8.8.8.8, 10.0.0.1' };
    let last;
    for (let i = 0; i < 11; i++) last = await call({ action: 'login', email: 'a@b.c', password: 'x' }, { token: '', headers: hdr });
    assert.equal(last.status, 429);
    assert.equal(last.json.error, 'busy');
    assert.equal(calls.length, 10);
  });
  test('refresh: Supabase 400 -> 401 expired', async () => {
    responder = () => json(400, {});
    const r = await call({ action: 'refresh', refresh_token: 'old' }, { token: '' });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'expired');
  });
  test('stats: days whitelist and gap-free daily series', async () => {
    responder = url => url.includes('rpc/admin_daily_stats') ? json(200, []) : json(200, [{ answer: 'x'.repeat(500) }]);
    const r = await call({ action: 'stats', days: 5 });
    assert.equal(r.json.days, 30);
    assert.equal(r.json.daily.length, 30);
    const days = r.json.daily.map(d => d.day);
    assert.deepEqual([...days].sort(), days);
    assert.equal(r.json.abstained[0].answer.length, 300);
    assert.equal(r.json.daily[0].questions, 0);
    const r7 = await call({ action: 'stats', days: '7' });
    assert.equal(r7.json.days, 7);
    assert.equal(r7.json.daily.length, 7);
  });
  test('stats: the "no answer" list also has answers where the AI said ไม่พบข้อมูล', async () => {
    responder = url => json(200, url.includes('rpc/admin_daily_stats') ? [] : []);
    await call({ action: 'stats', days: 7 });
    const lists = calls.filter(c => c.url.includes('/rest/v1/chat_logs?')).map(c => decodeURIComponent(c.url));
    assert.equal(lists.length, 4);
    assert.ok(lists.some(u => u.includes('&or=(route.eq.abstain,and(gate_pass.is.true,answer.ilike.*ไม่พบข้อมูล*))&')), lists.join('\n'));
  });
  test('stats: the slowest answers come with their step timings (greetings, stopped and cached ones left out)', async () => {
    responder = url => json(200, url.includes('rpc/admin_daily_stats') ? [] : [{ question: 'q', latency_ms: 18000, timings: { router: 1000, answer: 16000 } }]);
    const r = await call({ action: 'stats', days: 7 });
    assert.deepEqual(r.json.slow, [{ question: 'q', latency_ms: 18000, timings: { router: 1000, answer: 16000 } }]);
    const slow = calls.map(c => decodeURIComponent(c.url)).find(u => u.includes('order=latency_ms.desc'));
    assert.ok(slow, 'a query ordered by latency');
    assert.match(slow, /select=[^&]*\btimings\b/);
    assert.match(slow, /&cached=is\.false&/);
    assert.match(slow, /&route=not\.in\.\(chat,stopped\)&/);
    assert.match(slow, /&created_at=gte\./);
  });
  test('exportRows: every column, by id, one page at a time; next is the last id until a page comes back empty', async () => {
    responder = () => json(200, [{ id: 3, unit: 'A' }, { id: 8, unit: 'B' }]);
    const first = await call({ action: 'exportRows', table: 'contacts' }, { token: 'abc' });
    assert.equal(first.status, 200);
    assert.deepEqual(first.json, { rows: [{ id: 3, unit: 'A' }, { id: 8, unit: 'B' }], next: 8 });
    assert.equal(calls[0].url, 'https://stub.supabase.test/rest/v1/contacts?select=*&order=id.asc&limit=500');
    assert.equal(calls[0].headers.Authorization, 'Bearer abc');

    // The next page starts after the last id, so a row added or removed meanwhile cannot shift the pages.
    responder = () => json(200, []);
    const last = await call({ action: 'exportRows', table: 'courses', after: '8' });
    assert.deepEqual(last.json, { rows: [], next: null });
    assert.equal(calls[1].url, 'https://stub.supabase.test/rest/v1/courses?select=*&order=id.asc&limit=500&id=gt.8');
  });
  test('removeDoc: false -> 404, true -> ok', async () => {
    responder = () => json(200, false);
    assert.equal((await call({ action: 'removeDoc', id: 1 })).status, 404);
    responder = () => json(200, true);
    assert.equal((await call({ action: 'removeDoc', id: 1 })).status, 200);
  });
  test('saveDoc with searchable:false skips chunking/embedding and calls rpc once', async () => {
    responder = () => json(200, { id: 1 });
    const r = await call({ action: 'saveDoc', slug: 'my doc', content: '# T\n## A\n[กรอก: x]', searchable: false });
    assert.equal(r.status, 200);
    assert.equal(r.json.chunks, 0);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /rpc\/save_handbook_doc$/);
    assert.equal(calls[0].body.p_slug, 'my-doc');
    assert.equal(calls[0].body.p_title, 'T');
    assert.equal(calls[0].body.p_id, null);
  });
  test('saveDoc maps Postgres 40001 -> 409 and 23505 -> 400', async () => {
    responder = () => json(400, { code: '40001', message: 'x' });
    assert.equal((await call({ action: 'saveDoc', slug: 'a', content: 'x', searchable: false })).status, 409);
    responder = () => json(409, { code: '23505', message: 'dup' });
    assert.equal((await call({ action: 'saveDoc', slug: 'a', content: 'x', searchable: false })).status, 400);
  });
});

describe('logout', () => {
  test('revokes the login at Supabase Auth with the bearer token', async () => {
    responder = () => new Response(null, { status: 204 });
    const r = await call({ action: 'logout' }, { token: 'tok-123' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://stub.supabase.test/auth/v1/logout?scope=local');
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].headers.Authorization, 'Bearer tok-123');
  });
  test('an expired or already revoked token still logs out (nothing left to revoke)', async () => {
    responder = () => json(401, { message: 'invalid JWT' });
    const r = await call({ action: 'logout' }, { token: 'old' });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
  });
  test('without a token: 401 before any network call', async () => {
    const r = await call({ action: 'logout' }, { token: '' });
    assert.equal(r.status, 401);
    assert.equal(calls.length, 0);
  });
});
