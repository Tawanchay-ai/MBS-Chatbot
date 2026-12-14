// The files of a table backup, made in the admin page ("สำรองทุกตาราง (.zip)").
//
//   README.txt      when it was made, rows per table, how to restore
//   sql/<table>.sql puts the rows back: Supabase → SQL Editor → paste → Run (one table per file)
//   csv/<table>.csv the same rows for Excel or Google Sheets (UTF-8 with BOM so Thai shows correctly)
//
// Each SQL file empties its table and inserts the saved rows in one transaction, so a failed run
// changes nothing. The rows travel as one JSON array read by jsonb_populate_recordset, which turns
// each value into the column's type; no value is ever pasted into the SQL text itself.

const PLAIN = /^[a-z_][a-z0-9_]*$/;

function columnsOf(rows) {
  const cols = [];
  for (const row of rows) for (const key of Object.keys(row)) if (!cols.includes(key)) cols.push(key);
  return cols;
}

export function toCsv(rows) {
  const cols = columnsOf(rows);
  if (!cols.length) return '﻿';
  const cell = v => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(','))];
  return `﻿${lines.join('\r\n')}\r\n`;
}

// A dollar-quote tag that does not occur in the text: $mbs$, else $mbs1$, $mbs2$, ...
function quoteTag(text) {
  for (let i = 0; ; i++) {
    const tag = `$mbs${i || ''}$`;
    if (!text.includes(tag)) return tag;
  }
}

export function restoreSql(table, rows, { label, stamp }) {
  if (!PLAIN.test(table)) throw new Error(`not a table name: ${table}`);
  const cols = columnsOf(rows);
  const bad = cols.find(c => !PLAIN.test(c));
  if (bad) throw new Error(`not a column name: ${bad}`);
  const lines = [
    `-- MBS ChatBot: กู้คืนตาราง ${label} (${table}) ${rows.length} แถว จากไฟล์สำรองเมื่อ ${stamp}`,
    '-- วิธีใช้: Supabase → SQL Editor → วางทั้งไฟล์ → Run',
    '-- ลบข้อมูลปัจจุบันของตารางนี้ทั้งหมด แล้วใส่แถวตามไฟล์สำรอง ถ้าผิดพลาดตรงไหนจะยกเลิกทั้งหมด ข้อมูลเดิมไม่หาย',
    '',
    'begin;',
    '',
    `delete from ${table};`,
  ];
  if (rows.length) {
    const json = `[\n${rows.map(r => JSON.stringify(r)).join(',\n')}\n]`;
    const tag = quoteTag(json);
    lines.push(
      `insert into ${table} (${cols.join(', ')})`,
      `select ${cols.join(', ')}`,
      `from jsonb_populate_recordset(null::${table}, ${tag}${json}${tag}::jsonb);`,
    );
  }
  lines.push(
    '-- ให้แถวที่เพิ่มใหม่ภายหลังได้รหัส (id) ต่อจากแถวสุดท้าย',
    `select setval(pg_get_serial_sequence('${table}', 'id'), coalesce(max(id), 0) + 1, false) from ${table};`,
    '',
    'commit;',
    '',
  );
  return lines.join('\n');
}

// tables: { name: { label, rows } } in the order the files should appear.
export function backupFiles(tables, { stamp }) {
  const entries = Object.entries(tables);
  const readme = [
    `สำรองตารางข้อมูล MBS ChatBot เมื่อ ${stamp}`,
    '',
    'ตารางในชุดนี้',
    ...entries.map(([name, t]) => `- ${t.label} (${name}) ${t.rows.length} แถว`),
    '',
    'ไฟล์ในชุดนี้',
    '- sql/<ชื่อตาราง>.sql  ใช้กู้คืนตารางนั้น ลบข้อมูลปัจจุบันของตารางแล้วใส่แถวตามไฟล์สำรอง',
    '- csv/<ชื่อตาราง>.csv  ข้อมูลเดียวกันสำหรับเปิดดูใน Excel หรือ Google Sheets (ใช้ดูเท่านั้น กู้คืนด้วยไฟล์ .sql)',
    '',
    'วิธีกู้คืน',
    '1. เปิด Supabase → SQL Editor',
    '2. เปิดไฟล์ .sql ของตารางที่ต้องการ คัดลอกทั้งไฟล์ไปวาง แล้วกด Run',
    '3. ทำซ้ำกับตารางอื่นที่ต้องการกู้ (กู้เฉพาะตารางที่ต้องการได้)',
    '',
    'ถ้ารัน supabase/seed_real.sql ไปแล้วข้อมูลที่แก้ในหลังบ้านหาย ให้กู้ 6 ตารางที่ไฟล์นั้นลบ:',
    'academic_calendar, programs, admissions, internships, advisors, contacts',
    '',
    'คู่มือการเรียนไม่อยู่ในชุดนี้ ใช้ปุ่ม "ดาวน์โหลดทั้งหมด (.zip)" ในหน้าคู่มือการเรียน',
    '',
  ].join('\r\n');
  return [
    { name: 'README.txt', text: `﻿${readme}` },
    ...entries.map(([name, t]) => ({ name: `sql/${name}.sql`, text: restoreSql(name, t.rows, { label: t.label, stamp }) })),
    ...entries.map(([name, t]) => ({ name: `csv/${name}.csv`, text: toCsv(t.rows) })),
  ];
}
