// ทดสอบการค้นคู่มือและดูคะแนนของแต่ละก้อน ใช้ตั้งค่า MIN_DOC_SCORE
// ใช้:  npm run search-test -- "ตารางสอบซ้อนต้องแจ้งก่อนกี่วัน"
// หมายเหตุ: ใช้คำถามตรง ๆ เป็นคำค้น (ในระบบจริง Router จะสรุปคำสำคัญให้ก่อน)
import { embed } from '../api/_lib/llm.js';
import { searchHandbook } from '../api/_lib/supabase.js';
import { searchTerms } from '../api/_lib/plan.js';

const query = process.argv.slice(2).join(' ').trim();
if (!query) {
  console.error('ใส่คำถาม เช่น  npm run search-test -- "ลาออก ขั้นตอน"');
  process.exit(1);
}

const terms = searchTerms(query);
const [vector] = await embed([query], 'query');
const results = await searchHandbook(vector, terms, 6);
const min = Number(process.env.MIN_DOC_SCORE || 0.71);

console.log(`คำค้น: ${query}\nคำสำคัญ: ${terms.join(', ') || '(ไม่มี)'}\nMIN_DOC_SCORE: ${min}\n`);
for (const r of results) {
  const mark = r.score >= min ? 'ผ่าน' : 'ตก ';
  console.log(`[${mark}] score ${r.score.toFixed(3)} (ความหมาย ${r.vector_score.toFixed(3)}, คำสำคัญ ${r.keyword_score.toFixed(2)})  ${r.heading}`);
}
