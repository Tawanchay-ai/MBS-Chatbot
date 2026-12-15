// Front-end logic evaluated in Node with node:vm, no DOM:
//  - js/app.js is a DOM-bound IIFE, so only the pure rendering helpers (esc, textToHTML, splitFollow, ...) are
//    sliced out of its source text and evaluated; the application file itself is not changed.
//  - js/api.js and js/data.js run against a fake `window`.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = f => readFileSync(new URL(`../js/${f}`, import.meta.url), 'utf8');

// ---------- app.js helpers ----------
const appSrc = read('app.js');
const from = appSrc.indexOf('  const esc = ');
const to = appSrc.indexOf('  const answerText = ');
assert.ok(from > 0 && to > from, 'markers for the pure helpers must still exist in js/app.js');
const chunk = appSrc.slice(from, to);
const H = vm.runInNewContext(`${chunk}\n({ esc, inlineHTML, textToHTML, splitFollow: (...a) => JSON.stringify(splitFollow(...a)) });`);
// results of the vm realm are passed through JSON so deepEqual compares plain host-realm objects
const { esc, textToHTML } = H;
const splitFollow = (...a) => JSON.parse(H.splitFollow(...a));

describe('esc', () => {
  test('escapes & < > " \'', () => {
    assert.equal(esc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  });
  test('coerces non-strings', () => {
    assert.equal(esc(12), '12');
    assert.equal(esc(null), 'null');
  });
});

describe('textToHTML: model output is escaped', () => {
  test('raw HTML and script tags never survive', () => {
    const html = textToHTML('<script>alert(1)</script><img src=x onerror=alert(1)>');
    assert.ok(!html.includes('<script'));
    assert.ok(!html.includes('<img'));
    assert.match(html, /&lt;script&gt;/);
  });

  test('allowed tags are only p, br, strong, ol, ul, li, a, button', () => {
    const nasty = '# <b>h</b>\n1. <i>x</i>\n- <u>y</u>\n**<em>z</em>** <iframe src=//e>';
    const tags = new Set([...textToHTML(nasty).matchAll(/<\/?([a-z0-9]+)/gi)].map(m => m[1]));
    for (const t of tags) assert.ok(['p', 'br', 'strong', 'ol', 'ul', 'li', 'a', 'button'].includes(t), t);
  });

  test('quotes in text cannot break out of an attribute', () => {
    const html = textToHTML('see https://example.com/a"onmouseover="alert(1)');
    const tag = html.match(/<a ([^>]*)>/)[1];
    // the quotes are entity-escaped, so the tag keeps exactly its three attributes
    assert.deepEqual([...tag.matchAll(/ ?(\w+)="/g)].map(m => m[1]), ['href', 'target', 'rel']);
    assert.ok(!tag.slice(6).slice(0, -1).split('" target=')[0].includes('"'));
  });
});

describe('textToHTML: links', () => {
  test('http(s) URLs become anchors with target and rel', () => {
    const html = textToHTML('ดูที่ https://example.com/path?a=1 และ http://example.org');
    assert.match(html, /<a href="https:\/\/example\.com\/path\?a=1" target="_blank" rel="noopener noreferrer">https:\/\/example\.com\/path\?a=1<\/a>/);
    assert.match(html, /<a href="http:\/\/example\.org" target="_blank"/);
  });

  test('a URL in quotes stops at the closing quote', () => {
    for (const [q1, q2] of [['"', '"'], ["'", "'"], ['“', '”'], ['(', ')'], ['<', '>']]) {
      const html = textToHTML(`สมัครที่ ${q1}https://example.com/apply?a=1&b=2${q2} ได้เลย`);
      const href = html.match(/<a href="([^"]*)"/)[1];
      assert.equal(href, 'https://example.com/apply?a=1&amp;b=2', `${q1}...${q2}`);
    }
  });

  test('trailing punctuation is left outside the link', () => {
    const html = textToHTML('เว็บ https://example.com/x.');
    assert.match(html, /<a href="https:\/\/example\.com\/x" [^>]*>https:\/\/example\.com\/x<\/a>\./);
  });

  test('javascript:, data: and other schemes are not linked', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://example.com/f', 'vbscript:x', '//evil.test/x']) {
      assert.ok(!textToHTML(`คลิก ${bad}`).includes('<a '), bad);
    }
  });

  test('markdown link syntax is not turned into a link with a hidden target', () => {
    const html = textToHTML('[click](javascript:alert(1))');
    assert.ok(!html.includes('<a '));
  });
});

describe('textToHTML: structure', () => {
  test('paragraphs split on blank lines, single newlines become <br>', () => {
    assert.equal(textToHTML('a\nb\n\nc'), '<p>a<br>b</p><p>c</p>');
  });
  test('bold', () => {
    assert.equal(textToHTML('**ตัวหนา** ปกติ'), '<p><strong>ตัวหนา</strong> ปกติ</p>');
  });
  test('ordered list keeps its start number; "1)" also works', () => {
    assert.equal(textToHTML('3. c\n4. d'), '<ol start="3"><li>c</li><li>d</li></ol>');
    assert.equal(textToHTML('1) a\n2) b'), '<ol><li>a</li><li>b</li></ol>');
  });
  test('unordered lists with -, • and *', () => {
    assert.equal(textToHTML('- a\n• b\n* c'), '<ul><li>a</li><li>b</li><li>c</li></ul>');
  });
  test('switching list type closes the previous list', () => {
    assert.equal(textToHTML('1. a\n- b'), '<ol><li>a</li></ol><ul><li>b</li></ul>');
  });
  test('headings become a styled paragraph without ** markers', () => {
    assert.equal(textToHTML('### **หัวข้อ**'), '<p class="ans-h">หัวข้อ</p>');
  });
  test('a URL followed by [E1] still becomes one clean link', () => {
    const html = textToHTML('ดูที่ https://mbs.msu.ac.th/th/[E1] ครับ');
    assert.match(html, /<a href="https:\/\/mbs\.msu\.ac\.th\/th\/" target="_blank" rel="noopener noreferrer">https:\/\/mbs\.msu\.ac\.th\/th\/<\/a>/);
    assert.ok(!html.includes('[E1]'));
  });
  test('[E1] source markers are removed from the answer', () => {
    const html = textToHTML('ค่าเทอม 20,000 [E1][E12]');
    assert.ok(!/\[E\d+\]/.test(html));
    assert.ok(!html.includes('<button'));
    assert.match(html, /ค่าเทอม 20,000/);
  });
  test('empty input gives empty output', () => {
    assert.equal(textToHTML(''), '');
  });
});

describe('splitFollow', () => {
  test('splits "ถามต่อ:" suggestions off the body (max 3, trimmed, cites removed)', () => {
    const r = splitFollow('คำตอบ [E1]\n\nถามต่อ: ข้อ 1 | 2. ข้อสอง [E2] | - ข้อสาม | ข้อสี่');
    assert.equal(r.body, 'คำตอบ [E1]');
    assert.deepEqual(r.follows, ['ข้อ 1', 'ข้อสอง', 'ข้อสาม']);
  });
  test('accepts the full-width colon and newline separators', () => {
    assert.deepEqual(splitFollow('x\nถามต่อ：a\nb').follows, ['a', 'b']);
  });
  test('suggestions longer than 80 chars are dropped', () => {
    assert.deepEqual(splitFollow(`x\nถามต่อ: ${'ก'.repeat(81)} | สั้น`).follows, ['สั้น']);
  });
  test('no marker: body unchanged, no suggestions', () => {
    assert.deepEqual(splitFollow('แค่คำตอบ'), { body: 'แค่คำตอบ', follows: [] });
  });
  test('half-typed marker at the end of a streaming answer is hidden', () => {
    assert.equal(splitFollow('คำตอบ\nถามต').body, 'คำตอบ');
    assert.equal(splitFollow('คำตอบ\nถ').body, 'คำตอบ');
  });
  test('null/undefined input is safe', () => {
    assert.deepEqual(splitFollow(undefined), { body: '', follows: [] });
  });
});

// ---------- api.js / data.js against a fake window ----------
function makeWindow(mode, fetchImpl) {
  const win = {
    MBS_CONFIG: { mode, mockStepMs: 0, maxQuestionLength: 500 },
    crypto: { randomUUID: () => `uuid-${++win._n}` },
    _n: 0,
  };
  const ctx = vm.createContext({ window: win, crypto: win.crypto, fetch: fetchImpl, setTimeout, Date, Math, DOMException, TextDecoder, JSON });
  vm.runInContext(read('data.js'), ctx);
  vm.runInContext(read('api.js'), ctx);
  return win;
}
const ndjson = events => new Response(new ReadableStream({
  start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`${typeof e === 'string' ? e : JSON.stringify(e)}\n`)); c.close(); },
}), { status: 200 });
const noop = () => {};
const plain = v => JSON.parse(JSON.stringify(v)); // vm objects have another realm's prototypes

describe('MbsAPI live mode', () => {
  test('posts question, history and a stable session id; assembles meta + streamed text + log id', async () => {
    let sent;
    const win = makeWindow('live', async (url, init) => {
      sent = { url, init, body: JSON.parse(init.body) };
      return ndjson([
        { type: 'step', key: 'router' }, { type: 'step', key: 'docs' },
        { type: 'meta', route: 'document', backends: ['document'], evidence: [{ id: 'E1' }], gate: { pass: true, text: 'ok' } },
        { type: 'delta', text: 'สวัสดี' }, { type: 'delta', text: 'ครับ' },
        { type: 'log', id: 'LOG-1' }, { type: 'done' },
      ]);
    });
    const plans = [], steps = [], deltas = [];
    let seenMeta;
    const out = await win.MbsAPI.ask('ค่าเทอม', {
      history: [{ role: 'user', content: 'x' }],
      onPlan: p => plans.push(p), onStep: i => steps.push(i), onMeta: m => { seenMeta = m; }, onDelta: (t, all) => deltas.push([t, all]),
    });
    assert.equal(sent.url, '/api/chat');
    assert.equal(sent.init.method, 'POST');
    assert.deepEqual(sent.body, { question: 'ค่าเทอม', history: [{ role: 'user', content: 'x' }], session_id: 'uuid-1' });
    assert.deepEqual(plain(plans.at(-1)), ['ทำความเข้าใจคำถาม', 'ค้นคู่มือการเรียน']);
    assert.deepEqual(steps, [0, 1]);
    assert.equal(seenMeta.route, 'document');
    assert.deepEqual(deltas, [['สวัสดี', 'สวัสดี'], ['ครับ', 'สวัสดีครับ']]);
    assert.equal(out.text, 'สวัสดีครับ');
    assert.equal(out.logId, 'LOG-1');
    assert.equal(out.route, 'document');
    assert.equal(out.gate.pass, true);
  });

  test('HTTP 429 -> Error("busy"); other HTTP errors -> Error("server")', async () => {
    const mk = status => makeWindow('live', async () => new Response('{}', { status }));
    await assert.rejects(mk(429).MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'busy' });
    await assert.rejects(mk(500).MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'server' });
  });

  test('stream error events map to busy / server', async () => {
    const mk = code => makeWindow('live', async () => ndjson([{ type: 'error', code }]));
    await assert.rejects(mk('busy').MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'busy' });
    await assert.rejects(mk('timeout').MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'timeout' });
    await assert.rejects(mk('server').MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'server' });
    await assert.rejects(mk('something-new').MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'server' });
  });

  test('stream that ends without "done" is an error', async () => {
    const win = makeWindow('live', async () => ndjson([{ type: 'delta', text: 'partial' }]));
    await assert.rejects(win.MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'server' });
  });

  test('a stream that finishes without any answer text is an error, not an empty answer', async () => {
    for (const deltas of [[], [{ type: 'delta', text: '  \n ' }]]) {
      const win = makeWindow('live', async () => ndjson([
        { type: 'meta', route: 'document', backends: ['document'], evidence: [], gate: { pass: true, text: '' } },
        ...deltas, { type: 'done' },
      ]));
      await assert.rejects(win.MbsAPI.ask('q', { onPlan: noop, onStep: noop }), { message: 'server' });
    }
  });

  test('blank lines are skipped; defaults apply when meta is missing', async () => {
    const win = makeWindow('live', async () => ndjson(['', { type: 'delta', text: 'a' }, '   ', { type: 'done' }]));
    const out = await win.MbsAPI.ask('q', { onPlan: noop, onStep: noop });
    assert.equal(out.text, 'a');
    assert.equal(out.route, 'abstain');
    assert.deepEqual(plain(out.evidence), []);
  });

  test('newSession gives a new id; setSession ignores empty / non-string values', async () => {
    const win = makeWindow('live', async () => ndjson([{ type: 'done' }]));
    const api = win.MbsAPI;
    assert.equal(api.getSession(), 'uuid-1');
    api.newSession();
    assert.equal(api.getSession(), 'uuid-2');
    api.setSession('saved-session');
    assert.equal(api.getSession(), 'saved-session');
    api.setSession(''); api.setSession(null); api.setSession(5);
    assert.equal(api.getSession(), 'saved-session');
  });

  test('falls back to a generated id when crypto.randomUUID is unavailable', () => {
    const win = { MBS_CONFIG: { mode: 'live' }, crypto: undefined };
    const ctx = vm.createContext({ window: win, fetch: noop, setTimeout, Date, Math });
    vm.runInContext(read('data.js'), ctx);
    vm.runInContext(read('api.js'), ctx);
    assert.match(win.MbsAPI.getSession(), /^s-[a-z0-9]+-[a-z0-9]+$/);
  });
});

describe('MbsAPI.feedback', () => {
  test('posts id and value to /api/feedback and returns res.ok', async () => {
    let sent;
    const win = makeWindow('live', async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return new Response('{}', { status: 200 }); });
    assert.equal(await win.MbsAPI.feedback('LOG-1', -1), true);
    assert.deepEqual(sent, { url: '/api/feedback', body: { id: 'LOG-1', value: -1 } });
  });
  test('false without a log id, in mock mode, on HTTP error and on network failure', async () => {
    const live = makeWindow('live', async () => new Response('{}', { status: 404 }));
    assert.equal(await live.MbsAPI.feedback('', 1), false);
    assert.equal(await live.MbsAPI.feedback('LOG-1', 1), false);
    const down = makeWindow('live', async () => { throw new Error('offline'); });
    assert.equal(await down.MbsAPI.feedback('LOG-1', 1), false);
    let called = false;
    const mock = makeWindow('mock', async () => { called = true; return new Response('{}'); });
    assert.equal(await mock.MbsAPI.feedback('LOG-1', 1), false);
    assert.equal(called, false);
  });
});

describe('MbsAPI mock mode', () => {
  test('keyword rules pick a canned answer and report steps without any fetch', async () => {
    const win = makeWindow('mock', async () => { throw new Error('no network in mock mode'); });
    const plans = [];
    const out = await win.MbsAPI.ask('ค่าเทอม เท่าไร', { onPlan: p => plans.push(p), onStep: noop });
    assert.equal(out.route, 'document');
    assert.ok(out.html.includes('ค่าเทอม'));
    assert.deepEqual(plain(plans[0]), ['ทำความเข้าใจคำถาม', 'ค้นคู่มือการเรียน', 'ตรวจแหล่งที่มา', 'เขียนคำตอบ']);
  });

  test('unknown question gets the "not connected" abstain answer; a preset wins over text', async () => {
    const win = makeWindow('mock', noop);
    const unknown = await win.MbsAPI.ask('zzz ไม่มีคำตรงกัน', { onPlan: noop, onStep: noop });
    assert.equal(unknown.route, 'abstain');
    assert.equal(unknown.gate.pass, false);
    const preset = await win.MbsAPI.ask('zzz', { preset: win.MBS_DATA.QA.cal, onPlan: noop, onStep: noop });
    assert.equal(preset, win.MBS_DATA.QA.cal);
  });

  test('an aborted signal stops the mock run with AbortError', async () => {
    const win = makeWindow('mock', noop);
    const ac = new AbortController(); ac.abort();
    await assert.rejects(win.MbsAPI.ask('ค่าเทอม', { onPlan: noop, onStep: noop, signal: ac.signal }), { name: 'AbortError' });
  });
});

describe('MBS_DATA consistency', () => {
  const win = makeWindow('mock', noop);
  const D = win.MBS_DATA;
  test('every rule key and sample key exists in QA', () => {
    for (const [key] of D.RULES) assert.ok(D.QA[key], key);
    for (const key of D.SAMPLE_ORDER) assert.ok(D.QA[key], key);
    for (const cat of D.CATS) for (const key of cat.samples) assert.ok(D.QA[key], key);
  });
  test('every QA route has a step list and a route label', () => {
    for (const [key, qa] of Object.entries(D.QA)) {
      assert.ok(D.ROUTE_LABEL[qa.route], `${key} label`);
      assert.ok(qa.route === 'api' ? D.STEPS.api(qa.backends[0]).length : D.STEPS[qa.route]().length, `${key} steps`);
    }
  });
  test('abstain answers have no evidence and a failing gate', () => {
    for (const qa of Object.values(D.QA).filter(q => q.route === 'abstain')) {
      assert.deepEqual(plain(qa.evidence), []);
      assert.equal(qa.gate.pass, false);
    }
  });
});
