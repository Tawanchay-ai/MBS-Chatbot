// The admin page (admin.html + js/admin.js) in a real browser, with /api/admin answered by a local fake.
// Needs Playwright's Chromium; the project has no dependencies, so the tests are skipped without it.
// Nothing here reaches Supabase: the page is already "signed in" with a made-up token the fake accepts.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TABLES } from '../api/_lib/admin-tables.js';

let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }
const skip = chromium ? false : 'Playwright is not installed';

import { siteHeaders } from '../scripts/dev-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };

// What the fake database holds. Pages are 2 rows long so the courses need several calls.
const PAGE = 2;
const DATA = {
  contacts: [{ id: 1, unit: 'ฝ่ายวิชาการ', phone: '043-754333' }, { id: 4, unit: 'งาน "ทะเบียน", ชั้น 2', phone: null }],
  courses: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, course_code: `090010${i}`, course_name_th: `วิชาที่ ${i + 1}` })),
};
const exportCalls = [];
const logoutCalls = [];

function fakeAdmin(req, res) {
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.headers.authorization !== 'Bearer test-token') return send(401, { error: 'expired', message: 'กรุณาเข้าสู่ระบบ' });
    switch (body.action) {
      case 'schema': return send(200, { tables: TABLES, embed: 'test' });
      case 'drafts': return send(200, { drafts: [] });
      case 'docs': return send(200, { docs: [] });
      case 'rows': return send(200, { rows: DATA[body.table] || [] });
      case 'logout': logoutCalls.push(req.headers.authorization); return send(200, { ok: true });
      case 'exportRows': {
        exportCalls.push({ table: body.table, after: body.after });
        const rows = (DATA[body.table] || []).filter(r => !body.after || r.id > body.after).slice(0, PAGE);
        return send(200, { rows, next: rows.length ? rows[rows.length - 1].id : null });
      }
      default: return send(400, { error: 'action', message: 'ไม่รู้จักคำสั่งนี้' });
    }
  });
}

// Reads the uncompressed ("stored") ZIP the admin page writes.
function unzip(buf) {
  const files = {};
  let i = 0;
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const start = i + 30 + nameLen + buf.readUInt16LE(i + 28);
    files[buf.subarray(i + 30, i + 30 + nameLen).toString('utf8')] = buf.subarray(start, start + size).toString('utf8');
    i = start + size;
  }
  return files;
}

let server, base, browser;
before(async () => {
  if (skip) return;
  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/admin' && req.method === 'POST') return fakeAdmin(req, res);
    const rel = url.pathname === '/admin' ? '/admin.html' : url.pathname;
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !/^\/(admin\.html|js\/|css\/|assets\/)/.test(rel)) { res.writeHead(404); return res.end(); }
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

async function openTable(name) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, acceptDownloads: true });
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());   // fonts and anything else outside: offline
  await page.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', e => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  await page.addInitScript(() => sessionStorage.setItem('mbs-admin', JSON.stringify({ access_token: 'test-token', refresh_token: 'r', email: 'admin@test' })));
  await page.goto(`${base}/admin#/table/${name}`);
  await page.waitForSelector('table.data');
  return page;
}

describe('admin page: back up every table', { skip }, () => {
  test('the button on a table page downloads a zip with SQL and CSV of all tables, every row included', async () => {
    exportCalls.length = 0;
    const page = await openTable('contacts');
    try {
      const button = page.getByRole('button', { name: 'สำรองทุกตาราง (.zip)' });
      const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
      assert.match(download.suggestedFilename(), /^mbs-tables-\d{4}-\d{2}-\d{2}\.zip$/);
      const files = unzip(await readFile(await download.path()));

      const names = Object.keys(TABLES);
      assert.deepEqual(Object.keys(files), ['README.txt', ...names.map(n => `sql/${n}.sql`), ...names.map(n => `csv/${n}.csv`)]);

      // The courses came in three pages (2 + 2 + 1) and an empty one that ended the paging.
      assert.deepEqual(exportCalls.filter(c => c.table === 'courses').map(c => c.after ?? null), [null, 2, 4, 5]);
      const sql = files['sql/courses.sql'];
      const json = JSON.parse(sql.slice(sql.indexOf('$mbs$') + 5, sql.lastIndexOf('$mbs$')));
      assert.deepEqual(json, DATA.courses);
      assert.equal(files['csv/courses.csv'].trim().split('\r\n').length, 1 + DATA.courses.length);
      assert.match(files['csv/contacts.csv'], /"งาน ""ทะเบียน"", ชั้น 2"/);
      assert.match(files['README.txt'], /ช่องทางติดต่อ \(contacts\) 2 แถว/);

      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent === 'สำรองทุกตาราง (.zip)' && !b.disabled));
    } finally { await page.close(); }
  });
});

describe('admin page: log out', { skip }, () => {
  test('the log-out button revokes the login on the server and clears this tab', async () => {
    logoutCalls.length = 0;
    const page = await openTable('contacts');
    try {
      await page.locator('#logoutBtn').click();
      await page.waitForSelector('#loginView:not([hidden])');
      await page.waitForFunction(() => sessionStorage.getItem('mbs-admin') === null);
      for (let i = 0; i < 50 && !logoutCalls.length; i++) await new Promise(r => setTimeout(r, 20));
      assert.deepEqual(logoutCalls, ['Bearer test-token']);
    } finally { await page.close(); }
  });
});

describe('admin page under the site CSP (vercel.json)', { skip }, () => {
  test('opening a table and downloading the backup breaks no Content-Security-Policy rule', async () => {
    const page = await openTable('contacts');
    try {
      const button = page.getByRole('button', { name: 'สำรองทุกตาราง (.zip)' });
      await Promise.all([page.waitForEvent('download'), button.click()]);
      assert.deepEqual(await page.evaluate(() => window.__csp), []);
    } finally { await page.close(); }
  });
});
