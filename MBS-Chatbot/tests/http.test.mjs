// Request helpers shared by api/chat.js, api/admin.js and api/feedback.js.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { jsonBody, clientIp, rateLimiter } from '../api/_lib/http.js';

describe('jsonBody: the request body as a plain object', () => {
  test('an object body (already parsed by the platform) is used as it is', () => {
    const body = { question: 'q' };
    assert.equal(jsonBody({ body }), body);
  });

  test('a JSON text body is parsed', () => {
    assert.deepEqual(jsonBody({ body: '{"action":"schema","n":1}' }), { action: 'schema', n: 1 });
  });

  test('anything else becomes an empty object, so handlers can read fields without checks', () => {
    for (const body of [undefined, null, '', 'not json', 'null', '[1,2]', '42', 42, true, [1, 2]]) {
      assert.deepEqual(jsonBody({ body }), {}, JSON.stringify(body));
    }
  });
});

describe('clientIp: who is asking, for rate limits', () => {
  test('the first address in x-forwarded-for (the client; later ones are proxies)', () => {
    assert.equal(clientIp({ headers: { 'x-forwarded-for': ' 203.0.113.7 , 10.0.0.1' }, socket: { remoteAddress: '10.0.0.9' } }), '203.0.113.7');
  });

  test('falls back to the socket address, then to "unknown"', () => {
    assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '10.0.0.9' } }), '10.0.0.9');
    assert.equal(clientIp({ headers: { 'x-forwarded-for': '' }, socket: { remoteAddress: '10.0.0.9' } }), '10.0.0.9');
    assert.equal(clientIp({ headers: {} }), 'unknown');
  });
});

describe('rateLimiter', () => {
  const clock = () => { const c = { t: 1_000_000 }; c.now = () => c.t; return c; };

  test('blocks an address after `limit` requests a minute; other addresses are not affected', () => {
    const c = clock();
    const limited = rateLimiter({ limit: 2, now: c.now });
    assert.deepEqual([limited('a'), limited('a'), limited('a')], [false, false, true]);
    assert.equal(limited('b'), false);
    c.t += 60_001;
    assert.equal(limited('a'), false);
  });

  test('a full table drops only addresses idle for a minute, so a blocked address stays blocked', () => {
    const c = clock();
    const limited = rateLimiter({ limit: 1, max: 100, now: c.now });
    for (let i = 0; i < 50; i++) limited(`old-${i}`);
    c.t += 61_000;
    limited('attacker'); limited('attacker');
    assert.equal(limited('attacker'), true);
    for (let i = 0; i < 200; i++) limited(`new-${i}`);   // many fresh addresses fill the table
    assert.equal(limited('attacker'), true, 'still blocked');
    assert.ok(limited.size() <= 100);
  });

  test('when every entry is recent, the oldest addresses go first and the table stays bounded', () => {
    const c = clock();
    const limited = rateLimiter({ limit: 1, max: 10, now: c.now });
    for (let i = 0; i < 25; i++) { limited(`ip-${i}`); c.t += 1; }
    assert.ok(limited.size() <= 10);
    assert.equal(limited('ip-24'), true, 'the newest address is still counted');
  });
});
