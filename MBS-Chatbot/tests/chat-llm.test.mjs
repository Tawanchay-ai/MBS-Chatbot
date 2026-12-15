// api/_lib/llm.js: request building and response parsing for OpenAI and Gemini, with fetch stubbed.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { json, sse, openaiStreamBody } from './chat-helpers.mjs';
import { chatJSON, chatStream, embed, readPdf, providerInfo, ProviderError, EMBED_DIM } from '../api/_lib/llm.js';

const KEYS = ['LLM_PROVIDER', 'EMBED_PROVIDER', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'OPENAI_EMBED_MODEL', 'OPENAI_DRAFT_MODEL',
  'GEMINI_API_KEY', 'GEMINI_MODEL', 'GEMINI_EMBED_MODEL', 'GEMINI_DRAFT_MODEL', 'GEMINI_THINKING_LEVEL'];
const realEnv = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
const realConsole = { warn: console.warn };
let calls, queue;

const setEnv = env => { for (const k of KEYS) delete process.env[k]; Object.assign(process.env, env); };
const OPENAI = { LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-dummy' };
const GEMINI = { LLM_PROVIDER: 'gemini', GEMINI_API_KEY: 'g-dummy' };

before(() => {
  console.warn = () => {};
  // retries wait 0.7s / 1.8s in production; make them instant here
  globalThis.setTimeout = (fn, _ms, ...a) => realSetTimeout(fn, 0, ...a);
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    const next = queue.shift();
    if (!next) throw new Error('unexpected extra fetch');
    return typeof next === 'function' ? next() : next;
  };
});
after(() => {
  globalThis.fetch = realFetch; globalThis.setTimeout = realSetTimeout; Object.assign(console, realConsole);
  for (const k of KEYS) { if (realEnv[k] === undefined) delete process.env[k]; else process.env[k] = realEnv[k]; }
});
beforeEach(() => { calls = []; queue = []; setEnv(OPENAI); });

describe('provider selection', () => {
  test('defaults to openai; EMBED_PROVIDER defaults to LLM_PROVIDER; case-insensitive', () => {
    setEnv({});
    assert.deepEqual(providerInfo(), { llm: 'openai', embed: 'openai' });
    setEnv({ LLM_PROVIDER: 'GEMINI' });
    assert.deepEqual(providerInfo(), { llm: 'gemini', embed: 'gemini' });
    setEnv({ LLM_PROVIDER: 'gemini', EMBED_PROVIDER: 'OpenAI' });
    assert.deepEqual(providerInfo(), { llm: 'gemini', embed: 'openai' });
  });

  test('missing API key -> ProviderError 500 naming the variable, no request sent', async () => {
    setEnv({ LLM_PROVIDER: 'openai' });
    await assert.rejects(chatJSON('s', []), err => err instanceof ProviderError && err.status === 500 && /OPENAI_API_KEY/.test(err.message));
    setEnv({ LLM_PROVIDER: 'gemini' });
    await assert.rejects(chatJSON('s', []), /GEMINI_API_KEY/);
    assert.equal(calls.length, 0);
  });
});

describe('OpenAI', () => {
  test('chatJSON builds a JSON-mode request and returns the message content', async () => {
    setEnv({ ...OPENAI, OPENAI_MODEL: 'my-model' });
    queue.push(json(200, { choices: [{ message: { content: '{"route":"api"}' } }] }));
    const out = await chatJSON('SYS', [{ role: 'user', content: 'hi' }]);
    assert.equal(out, '{"route":"api"}');
    const c = calls[0];
    assert.equal(c.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(c.method, 'POST');
    assert.equal(c.headers.Authorization, 'Bearer sk-dummy');
    assert.equal(c.headers['Content-Type'], 'application/json');
    assert.equal(c.body.model, 'my-model');
    assert.equal(c.body.temperature, 0);
    assert.deepEqual(c.body.response_format, { type: 'json_object' });
    assert.deepEqual(c.body.messages, [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'hi' }]);
  });

  test('default model and empty choices -> empty string', async () => {
    queue.push(json(200, { choices: [] }));
    assert.equal(await chatJSON('s', []), '');
    assert.equal(calls[0].body.model, 'gpt-4o-mini');
  });

  test('chatStream sends stream:true, forwards each delta and returns the full text', async () => {
    queue.push(openaiStreamBody(['สวัส', 'ดี ', 'ครับ']));
    const pieces = [];
    const full = await chatStream('SYS', [{ role: 'user', content: 'q' }], p => pieces.push(p));
    assert.deepEqual(pieces, ['สวัส', 'ดี ', 'ครับ']);
    assert.equal(full, 'สวัสดี ครับ');
    assert.equal(calls[0].body.stream, true);
    assert.equal(calls[0].body.temperature, 0.2);
    assert.equal(calls[0].body.messages[0].role, 'system');
  });

  test('SSE parsing copes with tiny chunks, non-content events and a final line without newline', async () => {
    const body = [
      { choices: [{ delta: { role: 'assistant' } }] },
      { choices: [{ delta: { content: 'ก' } }] },
      { choices: [] },
      { choices: [{ delta: { content: 'ข' } }] },
      '[DONE]',
    ];
    queue.push(sse(body, { chunkSize: 3 }));
    const pieces = [];
    assert.equal(await chatStream('s', [], p => pieces.push(p)), 'กข');
    assert.deepEqual(pieces, ['ก', 'ข']);
  });

  test('embed: model, dimensions, results re-ordered by index', async () => {
    queue.push(json(200, { data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] }));
    const out = await embed(['a', 'b']);
    assert.deepEqual(out, [[1], [2]]);
    const c = calls[0];
    assert.equal(c.url, 'https://api.openai.com/v1/embeddings');
    assert.equal(c.body.model, 'text-embedding-3-small');
    assert.equal(c.body.dimensions, EMBED_DIM);
    assert.deepEqual(c.body.input, ['a', 'b']);
  });

  test('embed batches inputs in groups of 50', async () => {
    const texts = Array.from({ length: 120 }, (_, i) => `t${i}`);
    for (let i = 0; i < 3; i++) queue.push(() => json(200, { data: calls[i].body.input.map((_, index) => ({ index, embedding: [index] })) }));
    const out = await embed(texts);
    assert.equal(out.length, 120);
    assert.deepEqual(calls.map(c => c.body.input.length), [50, 50, 20]);
  });

  test('readPdf sends the file as a data URL', async () => {
    queue.push(json(200, { choices: [{ message: { content: 'draft' } }] }));
    assert.equal(await readPdf('SYS', 'PROMPT', 'QUJD', 'x.pdf'), 'draft');
    const user = calls[0].body.messages[1];
    assert.equal(user.content[0].file.filename, 'x.pdf');
    assert.equal(user.content[0].file.file_data, 'data:application/pdf;base64,QUJD');
    assert.deepEqual(user.content[1], { type: 'text', text: 'PROMPT' });
  });
});

describe('retry and error handling (shared by both providers)', () => {
  test('503 is retried and then succeeds', async () => {
    queue.push(json(503, { error: 'overloaded' }), json(502, {}), json(200, { choices: [{ message: { content: 'ok' } }] }));
    assert.equal(await chatJSON('s', []), 'ok');
    assert.equal(calls.length, 3);
  });

  test('gives up after two retries with a ProviderError carrying the status', async () => {
    queue.push(json(503, 'a'), json(503, 'b'), json(503, 'c'));
    await assert.rejects(chatJSON('s', []), err => err instanceof ProviderError && err.status === 503);
    assert.equal(calls.length, 3);
  });

  test('429 and 4xx are not retried', async () => {
    queue.push(json(429, { error: 'quota' }));
    await assert.rejects(chatJSON('s', []), err => err.status === 429);
    queue.push(json(400, { error: 'bad' }));
    await assert.rejects(chatJSON('s', []), err => err.status === 400);
    assert.equal(calls.length, 2);
  });

  test('error message has the URL (no query string, no key) and at most 300 chars of detail', async () => {
    setEnv(GEMINI);
    queue.push(new Response('x'.repeat(1000), { status: 400 }));
    await assert.rejects(chatStream('s', [], () => {}), err => {
      assert.match(err.message, /streamGenerateContent → 400 x{300}$/);
      assert.ok(!err.message.includes('alt=sse'));
      assert.ok(!err.message.includes('g-dummy'));
      return true;
    });
  });
});

describe('an answer stream with no text is an error', () => {
  // e.g. blocked by the provider's safety filter, or all tokens spent on thinking
  test('OpenAI: ProviderError 502 that names the finish reason', async () => {
    queue.push(sse([{ choices: [{ delta: { role: 'assistant' } }] }, { choices: [{ delta: {}, finish_reason: 'content_filter' }] }, '[DONE]']));
    await assert.rejects(chatStream('s', [], () => {}),
      err => err instanceof ProviderError && err.status === 502 && /content_filter/.test(err.message));
  });
  test('whitespace only counts as no text', async () => {
    queue.push(openaiStreamBody(['  ', '\n']));
    await assert.rejects(chatStream('s', [], () => {}), err => err instanceof ProviderError && err.status === 502);
  });
  test('Gemini: finish reason, or the block reason when the question itself was blocked', async () => {
    setEnv(GEMINI);
    queue.push(sse([{ candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }] }]));
    await assert.rejects(chatStream('s', [], () => {}),
      err => err instanceof ProviderError && err.status === 502 && /MAX_TOKENS/.test(err.message));
    queue.push(sse([{ promptFeedback: { blockReason: 'SAFETY' } }]));
    await assert.rejects(chatStream('s', [], () => {}), err => err.status === 502 && /SAFETY/.test(err.message));
  });
});

describe('a broken piece in the answer stream', () => {
  test('OpenAI: an unreadable data line is skipped; the rest of the answer arrives', async () => {
    queue.push(sse([{ choices: [{ delta: { content: 'ก่อน ' } }] }, '{"choices": [ broken', { choices: [{ delta: { content: 'หลัง' } }] }, '[DONE]']));
    const pieces = [];
    assert.equal(await chatStream('s', [], p => pieces.push(p)), 'ก่อน หลัง');
    assert.deepEqual(pieces, ['ก่อน ', 'หลัง']);
  });
  test('Gemini: an unreadable data line is skipped; the rest of the answer arrives', async () => {
    setEnv(GEMINI);
    queue.push(sse([{ candidates: [{ content: { parts: [{ text: 'ก่อน ' }] } }] }, 'not json', { candidates: [{ content: { parts: [{ text: 'หลัง' }] } }] }]));
    assert.equal(await chatStream('s', [], () => {}), 'ก่อน หลัง');
  });
});

describe('Gemini', () => {
  test('chatJSON: key in header, systemInstruction, role mapping, JSON mime type, text from parts', async () => {
    setEnv({ ...GEMINI, GEMINI_MODEL: 'gm' });
    queue.push(json(200, { candidates: [{ content: { parts: [{ text: '{"a":' }, { text: '1}' }] } }] }));
    const out = await chatJSON('SYS', [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]);
    assert.equal(out, '{"a":1}');
    const c = calls[0];
    assert.equal(c.url, 'https://generativelanguage.googleapis.com/v1beta/models/gm:generateContent');
    assert.equal(c.headers['x-goog-api-key'], 'g-dummy');
    assert.ok(!c.url.includes('g-dummy'), 'key must not be in the URL');
    assert.deepEqual(c.body.systemInstruction, { parts: [{ text: 'SYS' }] });
    assert.deepEqual(c.body.contents, [{ role: 'user', parts: [{ text: 'q' }] }, { role: 'model', parts: [{ text: 'a' }] }]);
    assert.equal(c.body.generationConfig.responseMimeType, 'application/json');
    assert.equal(c.body.generationConfig.temperature, 0);
  });

  test('chatJSON with no candidates -> empty string', async () => {
    setEnv(GEMINI);
    queue.push(json(200, {}));
    assert.equal(await chatJSON('s', []), '');
  });

  test('chatStream: alt=sse endpoint, deltas forwarded, thought parts hidden', async () => {
    setEnv(GEMINI);
    queue.push(sse([
      { candidates: [{ content: { parts: [{ text: 'secret thinking', thought: true }, { text: 'คำ' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'ตอบ' }] } }] },
      { candidates: [{ content: { parts: [] } }] },
    ]));
    const pieces = [];
    const full = await chatStream('s', [{ role: 'user', content: 'q' }], p => pieces.push(p));
    assert.deepEqual(pieces, ['คำ', 'ตอบ']);
    assert.equal(full, 'คำตอบ');
    assert.match(calls[0].url, /:streamGenerateContent\?alt=sse$/);
  });

  test('thinking: only with reasoning:true, level from GEMINI_THINKING_LEVEL, "off" disables', async () => {
    setEnv(GEMINI);
    const reply = () => sse([{ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }]);
    queue.push(reply(), reply(), reply());
    await chatStream('s', [], () => {});
    await chatStream('s', [], () => {}, { reasoning: true });
    assert.equal(calls[0].body.generationConfig.thinkingConfig, undefined);
    assert.deepEqual(calls[1].body.generationConfig.thinkingConfig, { thinkingLevel: 'medium' });
    setEnv({ ...GEMINI, GEMINI_THINKING_LEVEL: 'off' });
    await chatStream('s', [], () => {}, { reasoning: true });
    assert.equal(calls[2].body.generationConfig.thinkingConfig, undefined);
  });

  test('embed: query vs document task type, batch request, dimensionality', async () => {
    setEnv({ ...GEMINI, GEMINI_EMBED_MODEL: 'em' });
    queue.push(json(200, { embeddings: [{ values: [1] }, { values: [2] }] }), json(200, { embeddings: [{ values: [3] }] }));
    assert.deepEqual(await embed(['a', 'b'], 'query'), [[1], [2]]);
    assert.deepEqual(await embed(['c'], 'document'), [[3]]);
    assert.match(calls[0].url, /models\/em:batchEmbedContents$/);
    assert.equal(calls[0].body.requests[0].taskType, 'RETRIEVAL_QUERY');
    assert.equal(calls[0].body.requests[0].model, 'models/em');
    assert.equal(calls[0].body.requests[0].outputDimensionality, EMBED_DIM);
    assert.equal(calls[1].body.requests[0].taskType, 'RETRIEVAL_DOCUMENT');
  });

  test('EMBED_PROVIDER can differ from LLM_PROVIDER', async () => {
    setEnv({ ...GEMINI, EMBED_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-dummy' });
    queue.push(json(200, { data: [{ index: 0, embedding: [9] }] }));
    assert.deepEqual(await embed(['a']), [[9]]);
    assert.match(calls[0].url, /api\.openai\.com\/v1\/embeddings/);
  });

  test('readPdf: inline PDF data, draft model override', async () => {
    setEnv({ ...GEMINI, GEMINI_MODEL: 'small', GEMINI_DRAFT_MODEL: 'big' });
    queue.push(json(200, { candidates: [{ content: { parts: [{ text: 'draft' }] } }] }));
    assert.equal(await readPdf('SYS', 'PROMPT', 'QUJD'), 'draft');
    assert.match(calls[0].url, /models\/big:generateContent$/);
    assert.deepEqual(calls[0].body.contents[0].parts[0], { inlineData: { mimeType: 'application/pdf', data: 'QUJD' } });
  });
});
