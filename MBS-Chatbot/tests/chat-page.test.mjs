// The chat page (index.html + js/app.js) in a real browser, with /api/chat answered by a local fake.
// Needs Playwright's Chromium; the project has no dependencies, so the tests are skipped without it.
// Nothing here calls the real chatbot: the fake server below writes the answers.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }
const skip = chromium ? false : 'Playwright is not installed';

import { siteHeaders } from '../scripts/dev-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const wait = ms => new Promise(r => setTimeout(r, ms));

// Scripted answers, chosen by the question text.
const LINES = Array.from({ length: 50 }, (_, i) => `ย่อหน้าที่ ${i + 1} ของคำตอบยาว อธิบายขั้นตอนอย่างละเอียด\n\n`);
const SCRIPTS = {
  ยาว: { pieces: LINES, delay: 30 },
  พัง: { pieces: ['ส่วนแรกของคำตอบ ', 'ที่เขียนได้ก่อนระบบขัดข้อง'], delay: 20, error: 'server' },
  นาน: { pieces: [], delay: 0, error: 'timeout' },
};
const requests = [];

function fakeChat(req, res) {
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', async () => {
    const body = JSON.parse(raw || '{}');
    requests.push(body);
    const script = SCRIPTS[body.question] || { pieces: ['คำตอบสั้น'], delay: 0 };
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
    const send = o => res.write(`${JSON.stringify(o)}\n`);
    send({ type: 'step', key: 'router' });
    send({ type: 'step', key: 'docs' });
    send({ type: 'meta', route: 'document', backends: ['document'], evidence: [], gate: { pass: true, text: '' } });
    send({ type: 'step', key: 'answer' });
    for (const p of script.pieces) {
      await wait(script.delay);
      if (res.destroyed) return;
      send({ type: 'delta', text: p });
    }
    if (script.error) send({ type: 'error', code: script.error });
    else { send({ type: 'log', id: '123e4567-e89b-42d3-a456-426614174000' }); send({ type: 'done' }); }
    res.end();
  });
}

let server, base, browser;
before(async () => {
  if (skip) return;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/chat' && req.method === 'POST') return fakeChat(req, res);
    if (url.pathname === '/api/feedback') { res.writeHead(200); return res.end('{}'); }
    const rel = url.pathname === '/' ? '/index.html' : url.pathname;
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !/^\/(index\.html|js\/|css\/|assets\/)/.test(rel)) { res.writeHead(404); return res.end(); }
    try {
      const data = await readFile(file);
      res.writeHead(200, { ...siteHeaders(url.pathname), 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await new Promise(r => (server ? server.close(r) : r()));
});

async function openChat() {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());   // fonts and anything else outside: offline
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  await page.goto(base);
  return page;
}
async function askQ(page, q) {
  await page.fill('#q', q);
  await page.press('#q', 'Enter');
}
const scroll = page => page.$eval('#chat', c => ({ top: c.scrollTop, away: c.scrollHeight - c.scrollTop - c.clientHeight, height: c.scrollHeight }));
// Waits until the streaming answer is at least n paragraphs long.
const paragraphs = (page, n) => page.waitForFunction(k => document.querySelectorAll('#chat .msg.bot .answer p').length >= k, n);
const finished = page => page.waitForSelector('#chat .foot-row');

describe('chat page while an answer streams in', { skip }, () => {
  test('a reader who scrolled up stays where they are, and the earlier messages are not redrawn', async () => {
    const page = await openChat();
    try {
      await askQ(page, 'ยาว');
      await paragraphs(page, 20);
      await page.evaluate(() => {
        window.questionNode = document.querySelector('#chat .msg.user');
        const chat = document.getElementById('chat');
        chat.style.scrollBehavior = 'auto';   // the reader scrolls straight to the top
        chat.scrollTop = 0;
        chat.style.scrollBehavior = '';
      });
      await wait(150);
      const grown = (await scroll(page)).height;
      await paragraphs(page, 35);
      const mid = await scroll(page);
      assert.ok(mid.height > grown, 'the answer kept growing');
      assert.equal(mid.top, 0, 'not pulled back to the bottom');
      assert.equal(await page.evaluate(() => document.querySelector('#chat .msg.user') === window.questionNode), true,
        'the question bubble is the same element (only the answer is repainted)');
      assert.equal(await page.isVisible('#toBottom'), true, 'the jump-to-newest button is shown');
      await finished(page);
      assert.equal((await scroll(page)).top, 0, 'not pulled down when the answer finishes either');
    } finally { await page.close(); }
  });

  test('a reader at the bottom keeps following the answer to its end', async () => {
    const page = await openChat();
    try {
      await askQ(page, 'ยาว');
      await paragraphs(page, 25);
      assert.ok((await scroll(page)).away < 4, 'following mid-answer');
      await finished(page);
      assert.ok((await scroll(page)).away < 4, 'still at the end after it finishes');
    } finally { await page.close(); }
  });
});

describe('chat page when an answer fails', { skip }, () => {
  test('an error mid-answer keeps the text written so far, marked unfinished, with a resend button', async () => {
    const page = await openChat();
    try {
      await askQ(page, 'พัง');
      await page.waitForSelector('#chat [data-retry]');
      const bot = page.locator('#chat .msg.bot').last();
      assert.match(await bot.innerText(), /ส่วนแรกของคำตอบ ที่เขียนได้ก่อนระบบขัดข้อง/);
      assert.match(await bot.innerText(), /ตอบไม่จบ/);
      assert.match(await bot.innerText(), /ระบบตอบไม่ได้ในตอนนี้/);
      assert.equal(await bot.locator('[data-fb]').count(), 0, 'no 👍/👎: an unfinished answer has no log row to rate');
      const before = requests.length;
      await bot.locator('[data-retry]').click();
      for (let i = 0; i < 100 && requests.length === before; i++) await wait(20);
      await page.waitForSelector('#chat [data-retry]');   // the second try fails the same way
      assert.equal(requests.length, before + 1, 'the question was sent again');
      assert.equal(requests.at(-1).question, 'พัง');
      assert.equal(await page.locator('#chat .msg.user').count(), 1, 'the old question and partial answer were replaced, not duplicated');
    } finally { await page.close(); }
  });

  test('nothing written before the error: the usual error box, with its own text for a timeout', async () => {
    const page = await openChat();
    try {
      await askQ(page, 'นาน');
      await page.waitForSelector('#chat .answer.error');
      assert.match(await page.locator('#chat .answer.error').innerText(), /นานเกินไป/);
    } finally { await page.close(); }
  });
});

describe('chat history', { skip }, () => {
  test('a chat deleted while its answer is still coming in stays deleted', async () => {
    const page = await openChat();
    try {
      await askQ(page, 'สั้น');
      await finished(page);
      const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('mbs-chat-history-v1') || '[]').length);
      assert.equal(await saved(), 1);
      await askQ(page, 'ยาว');
      await paragraphs(page, 3);
      await page.evaluate(() => document.querySelector('[data-del-chat]').click());
      assert.equal(await saved(), 0, 'deleted at once');
      // The answer stops and a new, empty chat opens.
      await page.waitForFunction(() => !document.querySelector('#chat .msg.user'));
      await page.waitForTimeout(200);
      assert.equal(await saved(), 0, 'not saved back when the answer ends');
      assert.equal(await page.getAttribute('#send', 'aria-label'), 'ส่งคำถาม');
    } finally { await page.close(); }
  });
});

describe('chat page under the site CSP (vercel.json)', { skip }, () => {
  test('loading, asking and reading an answer breaks no Content-Security-Policy rule', async () => {
    const page = await openChat();
    try {
      assert.ok(await page.evaluate(() => Array.isArray(window.__csp)), 'violation listener installed');
      await page.waitForSelector('#q');
      await askQ(page, Object.keys(SCRIPTS)[0]);
      await finished(page);
      assert.deepEqual(await page.evaluate(() => window.__csp), []);
    } finally { await page.close(); }
  });
});
