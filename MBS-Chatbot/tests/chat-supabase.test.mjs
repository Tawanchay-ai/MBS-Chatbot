// api/_lib/supabase.js public (read-only) helpers: URL and header construction, error handling.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { json } from './chat-helpers.mjs';
import { searchHandbook, rpc, queryTable } from '../api/_lib/supabase.js';

const realFetch = globalThis.fetch;
const realEnv = { u: process.env.SUPABASE_URL, k: process.env.SUPABASE_ANON_KEY, s: process.env.SUPABASE_SERVICE_ROLE_KEY };
let calls, responder;

before(() => {
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    return responder();
  };
});
after(() => {
  globalThis.fetch = realFetch;
  for (const [k, v] of [['SUPABASE_URL', realEnv.u], ['SUPABASE_ANON_KEY', realEnv.k], ['SUPABASE_SERVICE_ROLE_KEY', realEnv.s]]) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
beforeEach(() => {
  calls = []; responder = () => json(200, []);
  process.env.SUPABASE_URL = 'https://stub.supabase.test';
  process.env.SUPABASE_ANON_KEY = 'anon-dummy';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-dummy';
});

describe('searchHandbook', () => {
  test('POSTs the embedding, terms and count to rpc/match_handbook with the anon key', async () => {
    responder = () => json(200, [{ id: 1 }]);
    const out = await searchHandbook([0.1, 0.2], ['ค่าเทอม'], 6);
    assert.deepEqual(out, [{ id: 1 }]);
    const c = calls[0];
    assert.equal(c.url, 'https://stub.supabase.test/rest/v1/rpc/match_handbook');
    assert.equal(c.method, 'POST');
    assert.deepEqual(c.body, { query_embedding: [0.1, 0.2], terms: ['ค่าเทอม'], match_count: 6 });
    assert.deepEqual(c.headers, { apikey: 'anon-dummy', Authorization: 'Bearer anon-dummy', 'Content-Type': 'application/json' });
  });

  test('match_count defaults to 4', async () => {
    await searchHandbook([1], []);
    assert.equal(calls[0].body.match_count, 4);
  });

  test('never uses the service_role key', async () => {
    await searchHandbook([1], []);
    await queryTable('programs?limit=1');
    await rpc('log_chat', {});
    assert.ok(calls.every(c => !JSON.stringify(c.headers).includes('service-dummy')));
  });
});

describe('rpc', () => {
  test('posts args to rpc/<name> and returns parsed JSON', async () => {
    responder = () => json(200, 'uuid-value');
    assert.equal(await rpc('log_chat', { p_question: 'q' }), 'uuid-value');
    assert.equal(calls[0].url, 'https://stub.supabase.test/rest/v1/rpc/log_chat');
    assert.deepEqual(calls[0].body, { p_question: 'q' });
  });
});

describe('queryTable', () => {
  test('GETs /rest/v1/<path> with auth headers and no body', async () => {
    responder = () => json(200, [{ a: 1 }]);
    const out = await queryTable('programs?select=id&limit=5');
    assert.deepEqual(out, [{ a: 1 }]);
    assert.equal(calls[0].url, 'https://stub.supabase.test/rest/v1/programs?select=id&limit=5');
    assert.equal(calls[0].method, 'GET');
    assert.deepEqual(calls[0].headers, { apikey: 'anon-dummy', Authorization: 'Bearer anon-dummy' });
    assert.equal(calls[0].body, undefined);
  });

  test('trailing slash on SUPABASE_URL is ignored', async () => {
    process.env.SUPABASE_URL = 'https://stub.supabase.test/';
    await queryTable('courses?limit=1');
    assert.equal(calls[0].url, 'https://stub.supabase.test/rest/v1/courses?limit=1');
  });
});

describe('errors', () => {
  test('non-OK response -> Error naming the target (without query string) and status, detail capped at 300 chars', async () => {
    responder = () => new Response('d'.repeat(1000), { status: 500 });
    await assert.rejects(queryTable('programs?select=secret_column&limit=5'), err => {
      assert.equal(err.message, `Supabase programs → 500 ${'d'.repeat(300)}`);
      return true;
    });
    await assert.rejects(rpc('log_chat', {}), /^Error: Supabase log_chat → 500 /);
    await assert.rejects(searchHandbook([1], []), /Supabase match_handbook → 500/);
  });

  test('missing SUPABASE_URL / SUPABASE_ANON_KEY throw before any request', async () => {
    delete process.env.SUPABASE_URL;
    await assert.rejects(queryTable('x'), /SUPABASE_URL/);
    process.env.SUPABASE_URL = 'https://stub.supabase.test';
    delete process.env.SUPABASE_ANON_KEY;
    await assert.rejects(rpc('x', {}), /SUPABASE_ANON_KEY/);
    assert.equal(calls.length, 0);
  });
});
