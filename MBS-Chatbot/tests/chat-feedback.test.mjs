// api/feedback.js: validation, method check and Supabase rpc mapping, with stubbed fetch.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { json, fakeRes, fakeReq } from './chat-helpers.mjs';

process.env.SUPABASE_URL = 'https://stub.supabase.test/';
process.env.SUPABASE_ANON_KEY = 'stub-anon-key';
const { default: handler } = await import('../api/feedback.js');

const ID = '123e4567-e89b-42d3-a456-426614174000';
const realFetch = globalThis.fetch;
const realError = console.error;
let calls, responder;

before(() => {
  console.error = () => {};
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    return responder();
  };
});
after(() => { globalThis.fetch = realFetch; console.error = realError; });
beforeEach(() => { calls = []; responder = () => json(200, true); });

async function call(body, opts = {}) {
  const res = fakeRes();
  await handler(fakeReq({ body, ...opts }), res);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null, headers: res.headers };
}

describe('POST /api/feedback', () => {
  test('non-POST -> 405 with Allow header', async () => {
    const r = await call({}, { method: 'GET' });
    assert.equal(r.status, 405);
    assert.equal(r.headers.Allow, 'POST');
    assert.deepEqual(r.json, { error: 'method' });
    assert.equal(calls.length, 0);
  });

  test('responses are JSON', async () => {
    const r = await call({ id: ID, value: 1 });
    assert.match(r.headers['Content-Type'], /application\/json/);
  });

  test('invalid id or value -> 400 and no database call', async () => {
    const bad = [
      undefined, null, {}, { id: ID }, { value: 1 },
      { id: 'nope', value: 1 }, { id: `${ID}x`, value: 1 }, { id: ID.slice(1), value: 1 },
      { id: `${ID}; drop table`, value: 1 },
    ];
    for (const body of bad) {
      const r = await call(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.deepEqual(r.json, { error: 'invalid' });
    }
    for (const value of [2, -2, 0.5, 'up', undefined, NaN, {}, 'abc']) {
      const r = await call({ id: ID, value });
      assert.equal(r.status, 400, String(value));
    }
    assert.equal(calls.length, 0);
  });

  // Number(null) and Number('') are 0, so these currently clear the vote instead of being rejected.
  test('value null / empty string should be rejected', { todo: 'Number(null) === 0 passes validation' }, async () => {
    for (const value of [null, '']) assert.equal((await call({ id: ID, value })).status, 400, String(value));
  });

  test('accepts 1, -1, 0 (also as numeric strings) and uppercase UUIDs', async () => {
    for (const value of [1, -1, 0, '1', '-1', '0']) {
      const r = await call({ id: ID.toUpperCase(), value });
      assert.equal(r.status, 200, String(value));
      assert.deepEqual(r.json, { ok: true });
    }
    assert.deepEqual(calls.map(c => c.body.p_value), [1, -1, 0, 1, -1, 0]);
  });

  test('calls rpc/set_feedback with the anon key and trims the trailing slash of SUPABASE_URL', async () => {
    await call({ id: ID, value: -1 });
    assert.equal(calls[0].url, 'https://stub.supabase.test/rest/v1/rpc/set_feedback');
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(calls[0].body, { p_log_id: ID, p_value: -1 });
    assert.equal(calls[0].headers.apikey, 'stub-anon-key');
    assert.equal(calls[0].headers.Authorization, 'Bearer stub-anon-key');
  });

  test('string body is parsed; unparsable body is invalid', async () => {
    assert.equal((await call(JSON.stringify({ id: ID, value: 1 }))).status, 200);
    assert.equal((await call('{broken')).status, 400);
  });

  test('rpc returning false (unknown log id) -> 404 { ok: false }', async () => {
    responder = () => json(200, false);
    const r = await call({ id: ID, value: 1 });
    assert.equal(r.status, 404);
    assert.deepEqual(r.json, { ok: false });
  });

  test('database failure -> 500 { error: "server" } with no internals', async () => {
    responder = () => json(500, { message: 'relation secret_table does not exist' });
    const r = await call({ id: ID, value: 1 });
    assert.equal(r.status, 500);
    assert.deepEqual(r.json, { error: 'server' });
  });
});
