// สคริปต์คู่มือการเรียน (ใช้น้อยมาก งานปกติให้แก้ที่หน้าหลังบ้าน /admin)
//
// ต้นฉบับของคู่มืออยู่ในตาราง handbook_docs (แก้ผ่าน /admin) ไม่ใช่ไฟล์ .md อีกต่อไป
//
//   npm run ingest -- --from-db               สร้างดัชนีค้นหาใหม่ทั้งหมดจาก handbook_docs
//                                             ใช้เมื่อเปลี่ยนผู้ให้บริการ embedding (EMBED_PROVIDER)
//   npm run ingest -- ../knowledge            นำไฟล์ .md เข้า "โปรเจกต์ Supabase ใหม่ที่ยังว่าง" เท่านั้น
//                                             ถ้า handbook_docs มีข้อมูลแล้ว สคริปต์จะหยุด ไม่ทับของที่แก้ในหลังบ้าน
//   npm run ingest -- ../knowledge --dry-run  ดูการแบ่งหัวข้อโดยไม่ส่งข้อมูล
//
// ต้องมี SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY และ key ของผู้ให้บริการ embedding ใน .env.local
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { embed, providerInfo } from '../api/_lib/llm.js';
import { adminRequest } from '../api/_lib/supabase.js';
import { chunkDoc, docTitle, PLACEHOLDER } from '../js/handbook-chunks.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const fromDb = args.includes('--from-db');
const folder = args.find(a => !a.startsWith('--'));
if (!fromDb && !folder) {
  console.error('ระบุ --from-db หรือโฟลเดอร์ไฟล์คู่มือ เช่น  npm run ingest -- ../knowledge');
  process.exit(1);
}

// ---------- 1. อ่านต้นฉบับ ----------
let docs;  // [{ slug, title, content, searchable }]
if (fromDb) {
  docs = JSON.parse(await adminRequest('handbook_docs?select=id,slug,title,content,searchable&order=slug.asc'));
  console.log(`อ่าน ${docs.length} เรื่องจาก handbook_docs`);
} else {
  const dir = path.resolve(folder);
  const files = (await readdir(dir)).filter(f => f.toLowerCase().endsWith('.md') && f.toLowerCase() !== 'readme.md').sort();
  docs = [];
  for (const f of files) {
    const content = (await readFile(path.join(dir, f), 'utf8')).replace(/\r\n/g, '\n').trim();
    const slug = f.replace(/\.md$/i, '');
    const searchable = !f.startsWith('00-');  // 00- = โน้ตสำหรับคนแก้ข้อมูล
    if (searchable && content.includes(PLACEHOLDER)) {
      console.error(`หยุด: ${f} ยังมีช่อง ${PLACEHOLDER} ...] ที่ไม่ได้กรอก`);
      process.exit(1);
    }
    docs.push({ slug, title: docTitle(content, slug), content, searchable });
  }
  if (!docs.length) {
    console.error(`ไม่พบไฟล์ .md ใน ${dir}`);
    process.exit(1);
  }
}

const chunks = docs.filter(d => d.searchable).flatMap(d => chunkDoc(d.slug, d.content));
for (const d of docs) {
  console.log(`${d.slug}: ${d.searchable ? `${chunkDoc(d.slug, d.content).length} หัวข้อ` : 'ไม่ใช้ตอบ'}`);
}
console.log(`รวม ${chunks.length} หัวข้อ จาก ${docs.length} เรื่อง`);

if (dryRun) {
  if (chunks.length) console.log('\nตัวอย่างหัวข้อแรก:\n' + chunks[0].content.slice(0, 400));
  process.exit(0);
}

if (!fromDb) {
  const existing = JSON.parse(await adminRequest('handbook_docs?select=id&limit=1'));
  if (existing.length) {
    console.error('หยุด: handbook_docs มีข้อมูลแล้ว ต้นฉบับอยู่ในหลังบ้าน (/admin) การนำเข้าจากไฟล์จะทับสิ่งที่แก้ไว้');
    console.error('ถ้าต้องการสร้างดัชนีค้นหาใหม่ ใช้  npm run ingest -- --from-db');
    process.exit(1);
  }
}

// ---------- 2. embedding ----------
const info = providerInfo();
console.log(`กำลังสร้าง embedding ด้วย ${info.embed} ...`);

// เก็บ embedding ไว้ใน .embed-cache.json เพื่อไม่ต้องเรียก API ซ้ำกับข้อความเดิม (ประหยัดโควตา)
const CACHE = path.resolve('.embed-cache.json');
let cache = {};
try { cache = JSON.parse(await readFile(CACHE, 'utf8')); } catch { cache = {}; }
const keyOf = c => createHash('sha256').update(`${info.embed}\n${c.content}`).digest('hex');
const missing = chunks.filter(c => !cache[keyOf(c)]);
console.log(`ใช้ embedding เดิม ${chunks.length - missing.length} หัวข้อ, สร้างใหม่ ${missing.length} หัวข้อ`);

for (let i = 0; i < missing.length; i += 20) {
  const batch = missing.slice(i, i + 20);
  for (let attempt = 1; ; attempt++) {
    try {
      const vecs = await embed(batch.map(c => c.content), 'document');
      batch.forEach((c, j) => { cache[keyOf(c)] = vecs[j]; });
      await writeFile(CACHE, JSON.stringify(cache));
      break;
    } catch (err) {
      if (err.status !== 429 || attempt >= 6) throw err;
      console.log(`โดนจำกัดโควตา รอ 30 วินาทีแล้วลองใหม่ (ครั้งที่ ${attempt})`);
      await new Promise(r => setTimeout(r, 30_000));
    }
  }
}

// ---------- 3. บันทึก ----------
if (!fromDb) {
  console.log('บันทึกต้นฉบับลง handbook_docs ...');
  const saved = JSON.parse(await adminRequest('handbook_docs', {
    method: 'POST',
    body: docs.map(d => ({ ...d, updated_by: 'นำเข้าจากไฟล์ .md' })),
    prefer: 'return=representation',
  }));
  await adminRequest('handbook_revisions', {
    method: 'POST',
    body: saved.map(d => ({ doc_id: d.id, slug: d.slug, title: d.title, content: d.content, saved_by: 'นำเข้าจากไฟล์ .md' })),
    prefer: 'return=minimal',
  });
}

console.log('แทนที่ดัชนีค้นหาในตาราง handbook_chunks ...');
await adminRequest('handbook_chunks?id=gte.0', { method: 'DELETE' });
const rows = chunks.map(c => ({ ...c, embedding: cache[keyOf(c)] }));
for (let i = 0; i < rows.length; i += 100) {
  await adminRequest('handbook_chunks', { method: 'POST', body: rows.slice(i, i + 100), prefer: 'return=minimal' });
}
console.log(`เสร็จแล้ว: ${rows.length} หัวข้อ (embedding: ${info.embed})`);
