// scripts/replace-chunks.mjs: ingest replaces the search index in one database call, never delete-then-insert.
// Fake request function only, no network.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { replaceChunks } from '../scripts/replace-chunks.mjs';

const rows = [
  { source: 'a', topic: 'A', heading: 'A1', content: 'one', embedding: [0.1, 0.2] },
  { source: 'b', topic: 'B', heading: 'B', content: 'two', embedding: [0.3, 0.4] },
];

describe('replaceChunks', () => {
  test('sends every chunk in one call to replace_handbook_chunks, with no separate DELETE', async () => {
    const calls = [];
    const n = await replaceChunks(rows, async (path, opts) => { calls.push({ path, ...opts }); return '2'; });
    assert.equal(n, 2);
    assert.deepEqual(calls, [{ path: 'rpc/replace_handbook_chunks', method: 'POST', body: { p_chunks: rows } }]);
  });

  test('refuses an empty list before calling the database', async () => {
    let called = false;
    await assert.rejects(replaceChunks([], async () => { called = true; }), /ไม่มีหัวข้อ/);
    assert.equal(called, false);
  });

  test('when the function is not in the database yet, says which SQL file to run', async () => {
    const request = async () => { throw new Error('Supabase POST rpc/replace_handbook_chunks → 404 {"code":"PGRST202"}'); };
    await assert.rejects(replaceChunks(rows, request), /supabase\/handbook\.sql/);
  });

  test('other errors pass through unchanged', async () => {
    const request = async () => { throw new Error('Supabase POST rpc/replace_handbook_chunks → 400 expected 768 dimensions'); };
    await assert.rejects(replaceChunks(rows, request), /expected 768 dimensions/);
  });
});
