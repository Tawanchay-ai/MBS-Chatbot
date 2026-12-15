// POST /api/admin  { action, ...args }   Back office for the admin page (/admin).
// Every action except login/refresh needs "Authorization: Bearer <access token>" from login.
// Supabase Row Level Security allows writes only for emails in the admins table (supabase/admin.sql).
//
//   login    { email, password }            → { access_token, refresh_token, expires_at, email }
//   refresh  { refresh_token }              → same as login
//   logout                                  → { ok }       revokes this login's refresh token at Supabase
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
//   exportRows { table, after? }            → { rows, next }  table backup: 500 rows by id after `after`; call again with next until it is null
//   stats     { days }                      → { days, daily, abstained, disliked, errors, slow }   usage page
//   pdfUpload { name, size }                → { path, uploadUrl }  the browser PUTs the PDF to uploadUrl
//   draftCreate { path, name, hint? }       → { draft }    queue a draft for an uploaded PDF (returns at once)
//   draftRun    { id }                      → { draft }    AI reads the PDF; result saved in handbook_drafts (slow)
//   drafts                                  → { drafts }   status of all drafts: reading | ready | failed
//   draftGet    { id }                      → { draft, viewUrl }   text of a finished draft
//   draftDelete { id }                      → { ok }
//   pdfAttach { id, path, name }            → { doc }      link an uploaded PDF to a document as its source
//   pdfView   { id }                        → { url }      one-hour link to a document's source PDF
// PDFs left unlinked for over a day (unsaved drafts, replaced files, deleted documents) are removed on the next upload.
import { authToken, authLogout, userRequest, SupabaseError, storageUploadUrl, storageViewUrl, storageDownload, storageDelete } from './_lib/supabase.js';
import { TABLES, cleanRow, cleanSlug, InputError } from './_lib/admin-tables.js';
import { embed, providerInfo, readPdf } from './_lib/llm.js';
import { PDF_DRAFT_SYSTEM, pdfDraftPrompt } from './_lib/prompts.js';
import { randomUUID } from 'node:crypto';
import { jsonBody, clientIp, rateLimiter } from './_lib/http.js';
import { chunkDoc, docTitle, PLACEHOLDER } from '../js/handbook-chunks.js';

const MAX_DOC = 200_000;
const PDF_BUCKET = 'handbook-sources';
const MAX_PDF = 20 * 1024 * 1024;  // also enforced by the bucket (supabase/admin.sql)
// The AI reads a PDF sent inline as base64 (a third larger); Gemini takes at most 20 MB per request.
const MAX_AI_PDF = 14 * 1024 * 1024;
const PDF_PATH = /^\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.pdf$/;
const LOGIN_LIMIT = 10;  // attempts per minute per IP
const EXPORT_PAGE = 500;  // rows per exportRows call: the largest table (courses) stays well under Vercel's 4.5 MB response limit
// The answer prompt tells the AI to say "ไม่พบข้อมูล" when the evidence does not answer the question.
const NOT_FOUND = '*ไม่พบข้อมูล*';

const tooManyLogins = rateLimiter({ limit: LOGIN_LIMIT });

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// A row id: a positive whole number, or its digits as text. Number() alone would also take true or [2].
const id = v => {
  const n = typeof v === 'number' || (typeof v === 'string' && /^\s*\d+\s*$/.test(v)) ? Number(v) : NaN;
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
    if (tooManyLogins(clientIp(req))) throw new HttpError(429, 'busy', 'ลองเข้าสู่ระบบหลายครั้งเกินไป รอ 1 นาทีแล้วลองใหม่');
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

  async logout(token) {
    try {
      await authLogout(token);
    } catch (err) {
      // An expired or already revoked login has nothing left to revoke.
      if (!(err instanceof SupabaseError && (err.status === 401 || err.status === 403))) throw err;
    }
    return { ok: true };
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

  // Background drafting: draftCreate returns at once; draftRun does the slow AI reading and stores the result
  // in handbook_drafts, so the page can close its dialog, poll `drafts`, and even be reloaded meanwhile.
  async draftCreate(token, body) {
    const path = String(body.path || '');
    if (!PDF_PATH.test(path)) throw new InputError('ไม่พบไฟล์ที่อัปโหลด');
    const row = {
      pdf_path: path,
      pdf_name: String(body.name || 'document.pdf').replace(/[\r\n]/g, ' ').slice(0, 150),
      hint: String(body.hint || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300) || null,
    };
    const [draft] = await userRequest(token, 'handbook_drafts', { method: 'POST', body: row, prefer: 'return=representation' });
    return { draft: listDraft(draft) };
  },

  async draftRun(token, body) {
    const draftId = id(body.id);
    const [row] = await userRequest(token, `handbook_drafts?id=eq.${draftId}&select=*`);
    if (!row) throw new HttpError(404, 'not_found', 'ไม่พบร่างนี้ อาจถูกลบไปแล้ว');
    if (row.status === 'ready') return { draft: listDraft(row) };
    if (row.status === 'failed' || Date.now() - Date.parse(row.created_at) > DRAFT_TIMEOUT_MS) {
      // "ลองใหม่": back to reading, with a fresh clock for the time-out check
      await userRequest(token, `handbook_drafts?id=eq.${draftId}`, {
        method: 'PATCH', body: { status: 'reading', error: null, created_at: new Date().toISOString(), finished_at: null },
      });
    }
    const finish = patch => userRequest(token, `handbook_drafts?id=eq.${draftId}`, {
      method: 'PATCH', body: { ...patch, finished_at: new Date().toISOString() }, prefer: 'return=representation',
    });
    try {
      const file = await storageDownload(token, PDF_BUCKET, row.pdf_path);
      if (file.subarray(0, 5).toString('latin1') !== '%PDF-') throw new InputError('ไฟล์นี้ไม่ใช่ PDF');
      if (file.length > MAX_AI_PDF) throw new InputError('ไฟล์ใหญ่เกิน 14 MB AI อ่านไม่ได้ แบ่งไฟล์หรือบีบอัดก่อน');
      const today = new Date().toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Bangkok' });
      let text = await readPdf(PDF_DRAFT_SYSTEM, pdfDraftPrompt({ filename: row.pdf_name, today, hint: row.hint }), file.toString('base64'), row.pdf_name);
      text = String(text || '').replace(/^```(?:markdown|md)?\s*\n/i, '').replace(/\n```\s*$/, '').trim();
      if (!text) throw new InputError('AI อ่านไฟล์นี้ไม่ได้ ลองไฟล์ที่ชัดกว่านี้ หรือพิมพ์เนื้อหาเอง');
      const [done] = await finish({ status: 'ready', draft: text, error: null });
      return { draft: listDraft(done) };
    } catch (err) {
      const busy = err?.status === 429 || err?.status === 503;
      const message = err instanceof InputError ? err.message
        : busy ? 'ระบบ AI ไม่ว่างหรือโควตาหมด ลบร่างนี้แล้วลองใหม่ภายหลัง'
          : 'อ่านไฟล์ไม่สำเร็จ ลบร่างนี้แล้วลองใหม่ หรือพิมพ์เนื้อหาเอง';
      console.error('[admin] draftRun failed:', err?.message || err);
      const [failed] = await finish({ status: 'failed', error: message }).catch(() => [null]);
      return { draft: listDraft(failed || { ...row, status: 'failed', error: message }) };
    }
  },

  async drafts(token) {
    const rows = await userRequest(token, 'handbook_drafts?select=id,pdf_name,status,error,created_by,created_at,finished_at&order=created_at.desc&limit=50');
    return { drafts: rows.map(listDraft) };
  },

  async draftGet(token, body) {
    const [row] = await userRequest(token, `handbook_drafts?id=eq.${id(body.id)}&select=*`);
    if (!row) throw new HttpError(404, 'not_found', 'ไม่พบร่างนี้ อาจถูกลบไปแล้ว');
    return { draft: { ...listDraft(row), text: row.draft, path: row.pdf_path }, viewUrl: await storageViewUrl(token, PDF_BUCKET, row.pdf_path) };
  },

  async draftDelete(token, body) {
    await userRequest(token, `handbook_drafts?id=eq.${id(body.id)}`, { method: 'DELETE', prefer: 'return=minimal' });
    return { ok: true };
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

  async stats(token, body) {
    const days = [7, 30, 90].includes(Number(body.days)) ? Number(body.days) : 30;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const recent = filter => userRequest(token,
      `chat_logs?select=created_at,question,route,answer,error,feedback&created_at=gte.${encodeURIComponent(since)}&${filter}&order=created_at.desc&limit=50`);
    const [rows, abstained, disliked, errors, slow] = await Promise.all([
      userRequest(token, 'rpc/admin_daily_stats', { method: 'POST', body: { p_days: days } }),
      // Questions the bot could not answer: it abstained, or it had evidence but the AI wrote "ไม่พบข้อมูล".
      // Both show which content is missing, so the admin page lists them together.
      recent(`or=(route.eq.abstain,and(gate_pass.is.true,answer.ilike.${encodeURIComponent(NOT_FOUND)}))`),
      recent('feedback=eq.-1'),
      recent('or=(route.eq.error,error.not.is.null)'),
      // The slowest answers with the time of each step (timings), to see which step makes them slow.
      // Greetings and cached answers take no time worth looking at; a stopped answer has no end.
      userRequest(token, `chat_logs?select=created_at,question,route,latency_ms,timings,error&created_at=gte.${encodeURIComponent(since)}`
        + '&cached=is.false&route=not.in.(chat,stopped)&latency_ms=not.is.null&order=latency_ms.desc&limit=20'),
    ]);
    // One entry per calendar day (Thai time), zeros included, oldest first, so the chart has no gaps.
    const byDay = new Map(rows.map(r => [r.day, r]));
    const today = new Date(Date.now() + 7 * 3_600_000);  // Asia/Bangkok, no daylight saving
    const daily = [];
    for (let i = days - 1; i >= 0; i--) {
      const day = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
      daily.push(byDay.get(day) || {
        day, questions: 0, sessions: 0, document: 0, api: 0, hybrid: 0, chat: 0, abstain: 0, errors: 0,
        answered: 0, cached: 0, thumbs_up: 0, thumbs_down: 0, avg_ms: null, ai_calls: 0, stopped: 0,
      });
    }
    const brief = r => ({ ...r, answer: r.answer ? String(r.answer).slice(0, 300) : null });
    return { days, daily, abstained: abstained.map(brief), disliked: disliked.map(brief), errors: errors.map(brief), slow };
  },

  async exportDocs(token) {
    const docs = await userRequest(token, 'handbook_docs?select=slug,title,content,searchable,updated_at&order=slug.asc');
    return { docs };
  },

  // Pages are cut by id (id > after) rather than by offset, so rows added or removed during a backup
  // cannot shift a page. The last page is the empty one: a page shorter than EXPORT_PAGE is not proof of
  // the end, because the database may return fewer rows per request than asked (its max-rows setting).
  async exportRows(token, body) {
    const name = table(body.table);
    const after = body.after === undefined || body.after === null || body.after === '' ? null : id(body.after);
    const rows = await userRequest(token, `${name}?select=*&order=id.asc&limit=${EXPORT_PAGE}${after ? `&id=gt.${after}` : ''}`);
    return { rows, next: rows.length ? rows[rows.length - 1].id : null };
  },
};

// A draft still "reading" after this long was cut off (function time limit or a crash).
const DRAFT_TIMEOUT_MS = 3 * 60 * 1000;
function listDraft(r) {
  const stuck = r.status === 'reading' && Date.now() - Date.parse(r.created_at) > DRAFT_TIMEOUT_MS;
  return {
    id: r.id, name: r.pdf_name, created_by: r.created_by, created_at: r.created_at, finished_at: r.finished_at,
    status: stuck ? 'failed' : r.status,
    error: stuck ? 'อ่านไฟล์นานเกินกำหนด ลบร่างนี้แล้วลองใหม่ หรือแบ่งไฟล์ให้เล็กลง' : r.error,
  };
}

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

  const body = jsonBody(req);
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
