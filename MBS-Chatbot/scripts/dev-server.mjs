// เซิร์ฟเวอร์สำหรับทดสอบบนเครื่อง: เสิร์ฟหน้าเว็บ และส่ง POST /api/* ไปที่ไฟล์ในโฟลเดอร์ api/
// ใช้:  npm run dev   แล้วเปิด http://localhost:3000 (หลังบ้าน: http://localhost:3000/admin)
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chatHandler from '../api/chat.js';
import feedbackHandler from '../api/feedback.js';
import adminHandler from '../api/admin.js';

const API = { '/api/chat': chatHandler, '/api/feedback': feedbackHandler, '/api/admin': adminHandler };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon',
};

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 400_000) break;  // handbook documents saved from /admin can be large
  }
  try { return JSON.parse(data || '{}'); } catch { return {}; }
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const apiHandler = API[url.pathname];
    if (apiHandler) {
      req.body = req.method === 'POST' ? await readBody(req) : {};
      return apiHandler(req, res);
    }
    // Static files (never serve server code or secrets)
    const notFound = () => { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); };
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return notFound(); }   // broken %-escape
    if (rel.endsWith('/') || rel === '/kiosk') rel = rel === '/kiosk' ? '/index.html' : `${rel}index.html`;
    if (rel === '/admin') rel = '/admin.html';  // Vercel does this with cleanUrls
    const file = path.join(ROOT, rel);
    // Inside ROOT only (an encoded ".." is decoded above), and never server code or secrets.
    const inside = path.relative(ROOT, file);
    const blocked = !inside || inside.startsWith('..') || path.isAbsolute(inside)
      || /(^|[\\/])(api|scripts)[\\/]|(^|[\\/])\.env/.test(inside);
    try {
      if (blocked) throw new Error('blocked');
      const info = await stat(file);
      if (!info.isFile()) throw new Error('not a file');
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(await readFile(file));
    } catch {
      notFound();
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createServer().listen(PORT, () => console.log(`MBS ChatBot: http://localhost:${PORT}`));
}
