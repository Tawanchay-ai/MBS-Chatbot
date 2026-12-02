// Splits one handbook document (Markdown) into searchable chunks.
// Shared by the admin page (preview), /api/admin (save) and scripts/ingest.mjs, so all three agree.
//
//   # ชื่อเรื่อง              → title of the document
//   > ที่มา / วันที่ปรับปรุง    → dropped from the intro chunk
//   ## หัวข้อย่อย             → one chunk per "##" section (heading + body)

export function docTitle(text, fallback = '') {
  const m = String(text || '').replace(/\r\n/g, '\n').match(/^#\s+(.+)$/m);
  return (m?.[1] || fallback).trim();
}

export function chunkDoc(slug, text) {
  const normalized = String(text || '').replace(/\r\n/g, '\n');
  const topic = docTitle(normalized, slug);
  const parts = normalized.split(/\n##\s+/);
  const chunks = [];

  const intro = parts[0].replace(/^#\s+.*$/m, '').replace(/^>.*$/gm, '').trim();
  if (intro) chunks.push({ source: slug, topic, heading: topic, content: `${topic}\n\n${intro}` });

  for (const part of parts.slice(1)) {
    const [first, ...rest] = part.split('\n');
    const heading = first.trim();
    const body = rest.join('\n').trim();
    if (!body) continue;
    chunks.push({ source: slug, topic, heading, content: `${heading}\n\n${body}` });
  }
  return chunks;
}

// Text the chatbot must never answer from. The editor blocks saving while any is left.
export const PLACEHOLDER = '[กรอก:';
