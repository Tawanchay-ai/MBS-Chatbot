// POST /api/admin  { action, ...args }   Back office for the admin page (/admin).
// Every action except login/refresh needs "Authorization: Bearer <access token>" from login.
// Supabase Row Level Security allows writes only for emails in the admins table (supabase/admin.sql).
//
//   login    { email, password }            → { access_token, refresh_token, expires_at, email }
//   refresh  { refresh_token }              → same as login
//   schema                                  → { tables }   labels and fields for the forms
//   rows     { table }                      → { rows }
//   insert   { table, row }                 → { row }
//   update   { table, id, row }             → { row }
//   remove   { table, id }                  → { ok }
//   docs                                    → { docs }     handbook documents (without content)
//   doc      { id }                         → { doc }
//   saveDoc  { id?, slug, content, searchable, updated_at? }  → { doc, chunks, embedded }
//   removeDoc { id }                        → { ok }
//   revisions { id }                        → { revisions }
//   revision  { revision_id }               → { revision }
//   exportDocs                              → { docs }     all documents with content (backup)
//   pdfUpload { name, size }                → { path, uploadUrl }  the browser PUTs the PDF to uploadUrl
//   pdfDraft  { path, name, hint? }         → { draft, viewUrl }   AI reads the PDF and writes a draft document
//   pdfAttach { id, path, name }            → { doc }      link an uploaded PDF to a document as its source
//   pdfView   { id }                        → { url }      one-hour link to a document's source PDF
// PDFs left unlinked for over a day (unsaved drafts, replaced files, deleted documents) are removed on the next upload.
import { authToken, userRequest, SupabaseError, storageUploadUrl, storageViewUrl, storageDownload, storageDelete } from './_lib/supabase.js';
import { TABLES, cleanRow, cleanSlug, InputError } from './_lib/admin-tables.js';
import { embed, providerInfo, readPdf } from './_lib/llm.js';
import { PDF_DRAFT_SYSTEM, pdfDraftPrompt } from './_lib/prompts.js';
import { randomUUID } from 'node:crypto';
import { chunkDoc, docTitle, PLACEHOLDER } from '../js/handbook-chunks.js';

const MAX_DOC = 200_000;
const PDF_BUCKET = 'handbook-sources';
const MAX_PDF = 20 * 1024 * 1024;  // also enforced by the bucket (supabase/admin.sql)
const PDF_PATH = /^\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.pdf$/;
const LOGIN_LIMIT = 10;  // attempts per minute per IP

const attempts = new Map();
function tooManyLogins(ip) {
  const now = Date.now();
  const recent = (attempts.get(ip) || []).filter(t => now - t < 60_000);
  recent.push(now);
  attempts.set(ip, recent);
  if (attempts.size > 5000) attempts.clear();
  return recent.length > LOGIN_LIMIT;
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const id = v => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new InputError('รหัสแถวไม่ถูกต้อง');
  return n;
};

function table(name) {
  if (!Object.hasOwn(TABLES, name)) throw new InputError('ไม่รู้จักตารางนี้');
  return name;
}

async function session(grant, body, check) {
  const t = await authToken(grant, body);
  const isAdmin = await userRequest(t.access_token, 'rpc/is_admin', { method: 'POST', body: {} });
  if (check && isAdmin !== true) throw new HttpError(403, 'not_admin', 'บัญชีนี้ไม่มีสิทธิ์ใช้หลังบ้าน');
  return {
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_at: t.expires_at || Math.floor(Date.now() / 1000) + (t.expires_in || 3600),
    email: t.user?.email || '',
  };
}

const ACTIONS = {
  async login(_, body, req) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
    if (tooManyLogins(ip)) throw new HttpError(429, 'busy', 'ลองเข้าสู่ระบบหลายครั้งเกินไป รอ 1 นาทีแล้วลองใหม่');
    const email = String(body.email || '').trim();
    const password = String(body.password || '');
    if (!email || !password) throw new InputError('กรอกอีเมลและรหัสผ่าน');
    try {
      return await session('password', { email, password }, true);
    } catch (err) {
      if (err instanceof SupabaseError && err.status === 400) {
        throw new HttpError(401, 'bad_login', 'อีเมลหรือรหัสผ่านไม่ถูกต้อง');
      }
      throw err;
    }
  },

  async refresh(_, body) {
    const token = String(body.refresh_token || '');
    if (!token) throw new HttpError(401, 'expired', 'กรุณาเข้าสู่ระบบใหม่');
    try {
      return await session('refresh_token', { refresh_token: token }, true);
    } catch (err) {
      if (err instanceof SupabaseError && (err.status === 400 || err.status === 401)) {
        throw new HttpError(401, 'expired', 'กรุณาเข้าสู่ระบบใหม่');
      }
      throw err;
    }
  },

  async schema() {
    return { tables: TABLES, embed: providerInfo().embed };
  },

  async rows(token, body) {
    const name = table(body.table);
    const rows = await userRequest(token, `${name}?select=*&order=${TABLES[name].order},id.asc&limit=1000`);
    return { rows };
  },

  async insert(token, body) {
    const name = table(body.table);
    const row = cleanRow(name, body.row);
    const [saved] = await userRequest(token, name, { method: 'POST', body: row, prefer: 'return=representation' });
    if (!saved) throw new HttpError(403, 'forbidden', 'ไม่มีสิทธิ์เพิ่มข้อมูล');
    return { row: saved };
  },

  async update(token, body) {
    const name = table(body.table);
    const row = { ...cleanRow(name, body.row, { partial: true }), updated_at: new Date().toISOString() };
    const [saved] = await userRequest(token, `${name}?id=eq.${id(body.id)}`, {
      method: 'PATCH', body: row, prefer: 'return=representation',
    });
    if (!saved) throw new HttpError(404, 'not_found', 'ไม่พบแถวนี้ อาจถูกลบไปแล้ว');
    return { row: saved };
  },

  async remove(token, body) {
    const name = table(body.table);
    const gone = await userRequest(token, `${name}?id=eq.${id(body.id)}`, { method: 'DELETE', prefer: 'return=representation' });
    if (!gone?.length) throw new HttpError(404, 'not_found', 'ไม่พบแถวนี้ อาจถูกลบไปแล้ว');
    return { ok: true };
  },

  async docs(token) {
    const [docs, chunks] = await Promise.all([
      userRequest(token, 'handbook_docs?select=id,slug,title,searchable,updated_at,updated_by,source_pdf_name&order=slug.asc'),
      userRequest(token, 'handbook_chunks?select=source&limit=5000'),
    ]);
    const counts = {};
    for (const c of chunks) counts[c.source] = (counts[c.source] || 0) + 1;
    return { docs: docs.map(d => ({ ...d, chunks: counts[d.slug] || 0 })) };
  },

  async doc(token, body) {
    const [doc] = await userRequest(token, `handbook_docs?id=eq.${id(body.id)}&select=*`);
    if (!doc) throw new HttpError(404, 'not_found', 'ไม่พบเรื่องนี้ อาจถูกลบไปแล้ว');
    return { doc };
  },

  async saveDoc(token, body) {
    const docId = body.id === null || body.id === undefined || body.id === '' ? null : id(body.id);
    const slug = cleanSlug(body.slug);
    const content = String(body.content || '').replace(/\r\n/g, '\n').trim();
    const searchable = body.searchable !== false;
    if (!content) throw new InputError('เนื้อหาว่างอยู่');
    if (content.length > MAX_DOC) throw new InputError('เนื้อหายาวเกินไป แบ่งเป็นหลายเรื่องแทน');
    if (searchable && content.includes(PLACEHOLDER)) {
      throw new InputError(`ยังมีช่อง ${PLACEHOLDER} ...] ที่ไม่ได้กรอก แชตบอตจะตอบข้อความนี้ตรง ๆ กรอกหรือลบออกก่อนบันทึก`);
    }
    const title = docTitle(content, slug);
    const chunks = searchable ? chunkDoc(slug, content) : [];

    // Reuse the stored embedding of any chunk whose text did not change: only edited sections cost an API call.
    const known = new Map();
    if (chunks.length) {
      let sources = [slug];
      if (docId) {
        const [old] = await userRequest(token, `handbook_docs?id=eq.${docId}&select=slug`);
        if (old?.slug && old.slug !== slug) sources.push(old.slug);
      }
      sources = sources.map(s => `"${s.replace(/"/g, '')}"`).join(',');
      const rows = await userRequest(token, `handbook_chunks?source=in.(${encodeURIComponent(sources)})&select=content,embedding`);
      for (const r of rows) known.set(r.content, typeof r.embedding === 'string' ? r.embedding : JSON.stringify(r.embedding));
    }
    const missing = chunks.filter(c => !known.has(c.content));
    if (missing.length) {
      const vectors = await embed(missing.map(c => c.content), 'document');
      missing.forEach((c, i) => known.set(c.content, `[${vectors[i].join(',')}]`));
    }

    try {
      const doc = await userRequest(token, 'rpc/save_handbook_doc', {
        method: 'POST',
        body: {
          p_id: docId,
          p_slug: slug,
          p_title: title,
          p_content: content,
          p_searchable: searchable,
          p_chunks: chunks.map(c => ({ heading: c.heading, content: c.content, embedding: known.get(c.content) })),
          p_expected_updated_at: body.updated_at || null,
        },
      });
      return { doc, chunks: chunks.length, embedded: missing.length };
    } catch (err) {
      if (err instanceof SupabaseError && err.code === '40001') {
        throw new HttpError(409, 'conflict', 'มีคนอื่นบันทึกเรื่องนี้ก่อนหน้าคุณ เปิดเรื่องนี้ใหม่เพื่อดูฉบับล่าสุด (ข้อความของคุณยังอยู่ในช่องแก้ไข คัดลอกเก็บไว้ก่อน)');
      }
      if (err instanceof SupabaseError && err.code === '23505') {
        throw new InputError('มีเรื่องที่ใช้ชื่อ (รหัส) นี้แล้ว');
      }
      throw err;
    }
  },

  async removeDoc(token, body) {
    const ok = await userRequest(token, 'rpc/delete_handbook_doc', { method: 'POST', body: { p_id: id(body.id) } });
    if (ok !== true) throw new HttpError(404, 'not_found', 'ไม่พบเรื่องนี้ อาจถูกลบไปแล้ว');
    return { ok: true };
  },

  async revisions(token, body) {
    const revisions = await userRequest(token,
      `handbook_revisions?doc_id=eq.${id(body.id)}&select=id,saved_at,saved_by,title&order=saved_at.desc&limit=50`);
    return { revisions };
  },

  async revision(token, body) {
    const [revision] = await userRequest(token, `handbook_revisions?id=eq.${id(body.revision_id)}&select=*`);
    if (!revision) throw new HttpError(404, 'not_found', 'ไม่พบฉบับนี้');
    return { revision };
  },

  async pdfUpload(token, body) {
    const name = String(body.name || '').trim();
    const size = Number(body.size);
    if (!/\.pdf$/i.test(name)) throw new InputError('เลือกไฟล์ PDF (.pdf)');
    if (!Number.isFinite(size) || size <= 0) throw new InputError('ไฟล์ว่างเปล่า');
    if (size > MAX_PDF) throw new InputError('ไฟล์ใหญ่เกิน 20 MB แบ่งไฟล์หรือบีบอัดก่อน');
    await removeStalePdfs(token);
    // Stored under a random name; the real file name is passed again when drafting.
    const path = `${new Date().toISOString().slice(0, 10)}/${randomUUID()}.pdf`;
    return { path, uploadUrl: await storageUploadUrl(token, PDF_BUCKET, path) };
  },

  async pdfDraft(token, body) {
    const path = String(body.path || '');
    if (!PDF_PATH.test(path)) throw new InputError('ไม่พบไฟล์ที่อัปโหลด');
    const name = String(body.name || 'document.pdf').replace(/[\r\n]/g, ' ').slice(0, 150);
    const hint = String(body.hint || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300);
    const file = await storageDownload(token, PDF_BUCKET, path);
    if (file.subarray(0, 5).toString('latin1') !== '%PDF-') throw new InputError('ไฟล์นี้ไม่ใช่ PDF');
    const today = new Date().toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Bangkok' });
    let draft = await readPdf(PDF_DRAFT_SYSTEM, pdfDraftPrompt({ filename: name, today, hint }), file.toString('base64'), name);
    draft = String(draft || '').replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim();
    if (!draft) throw new HttpError(502, 'empty', 'AI อ่านไฟล์นี้ไม่ได้ ลองไฟล์ที่ชัดกว่านี้ หรือพิมพ์เนื้อหาเอง');
    return { draft, viewUrl: await storageViewUrl(token, PDF_BUCKET, path) };
  },

  async pdfAttach(token, body) {
    const path = String(body.path || '');
    if (!PDF_PATH.test(path)) throw new InputError('ไม่พบไฟล์ที่อัปโหลด');
    const name = String(body.name || 'document.pdf').replace(/[\r\n]/g, ' ').slice(0, 150);
    const [doc] = await userRequest(token, `handbook_docs?id=eq.${id(body.id)}`, {
      method: 'PATCH', body: { source_pdf: path, source_pdf_name: name }, prefer: 'return=representation',
    });
    if (!doc) throw new HttpError(404, 'not_found', 'ไม่พบเรื่องนี้ อาจถูกลบไปแล้ว');
    return { doc };
  },

  async pdfView(token, body) {
    const [doc] = await userRequest(token, `handbook_docs?id=eq.${id(body.id)}&select=source_pdf`);
    if (!doc?.source_pdf) throw new HttpError(404, 'not_found', 'เรื่องนี้ยังไม่ได้แนบ PDF ต้นฉบับ');
    return { url: await storageViewUrl(token, PDF_BUCKET, doc.source_pdf) };
  },

  async exportDocs(token) {
    const docs = await userRequest(token, 'handbook_docs?select=slug,title,content,searchable,updated_at&order=slug.asc');
    return { docs };
  },
};

// Best effort: a failed cleanup never blocks an upload.
async function removeStalePdfs(token) {
  try {
    const stale = await userRequest(token, 'rpc/stale_handbook_pdfs', { method: 'POST', body: {} });
    if (Array.isArray(stale) && stale.length) {
      await storageDelete(token, PDF_BUCKET, stale);
      console.log(`[admin] removed ${stale.length} unlinked PDF(s)`);
    }
  } catch (err) {
    console.error('[admin] PDF cleanup failed:', err.message);
  }
}

const PUBLIC = new Set(['login', 'refresh']);

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  const reply = (status, obj) => {
    res.statusCode = status;
    res.end(JSON.stringify(obj));
  };
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return reply(405, { error: 'method' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body && typeof body === 'object' ? body : {};
  const action = String(body.action || '');
  if (!Object.hasOwn(ACTIONS, action)) return reply(400, { error: 'action', message: 'ไม่รู้จักคำสั่งนี้' });

  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!PUBLIC.has(action) && !token) return reply(401, { error: 'expired', message: 'กรุณาเข้าสู่ระบบ' });

  try {
    return reply(200, await ACTIONS[action](token, body, req));
  } catch (err) {
    if (err instanceof InputError) return reply(400, { error: 'invalid', message: err.message });
    if (err instanceof HttpError) return reply(err.status, { error: err.code, message: err.message });
    if (err instanceof SupabaseError) {
      // Expired or invalid login token: the page refreshes it and retries once.
      if (err.status === 401 || err.code === 'PGRST301' || err.code === 'PGRST303') {
        return reply(401, { error: 'expired', message: 'กรุณาเข้าสู่ระบบใหม่' });
      }
      if (err.status === 403 || err.code === '42501') {
        return reply(403, { error: 'forbidden', message: 'บัญชีนี้ไม่มีสิทธิ์แก้ไขข้อมูล' });
      }
    }
    if (err?.status === 429 || err?.status === 503) {
      console.error(`[admin] ${action} busy:`, err.message);
      return reply(503, { error: 'busy', message: 'ระบบ AI ที่ใช้สร้างดัชนีค้นหาไม่ว่างหรือโควตาหมด รอสักครู่แล้วกดบันทึกอีกครั้ง' });
    }
    console.error(`[admin] ${action} failed:`, err);
    return reply(500, { error: 'server', message: 'เกิดข้อผิดพลาดที่เซิร์ฟเวอร์ ลองใหม่อีกครั้ง' });
  }
}
