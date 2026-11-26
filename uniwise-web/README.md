# MBS ChatBot

แชตบอตตอบคำถามจากคู่มือการเรียนและฐานข้อมูลของคณะ ตอบเฉพาะเมื่อมีหลักฐาน ถ้าไม่มีจะงดตอบ

```
หน้าเว็บ (Vercel) → /api/chat (Vercel Function)
                       ├─ Router (LLM)        เลือกว่าจะค้นคู่มือ ฐานข้อมูล หรือทั้งสอง
                       ├─ ค้นคู่มือ             Supabase: handbook_chunks (pgvector + คำสำคัญ)
                       ├─ ค้นฐานข้อมูล          Supabase: ตารางปฏิทิน หลักสูตร ฯลฯ
                       ├─ Evidence Gate       ไม่มีหลักฐาน → งดตอบ
                       └─ ตอบ (LLM, streaming) อ้างอิงหลักฐาน [E1]
```

LLM ใช้ได้ทั้ง **OpenAI** และ **Gemini** เลือกด้วยตัวแปร `LLM_PROVIDER`

## โครงสร้างไฟล์

```
uniwise-web/
├── index.html, css/, js/, assets/   หน้าเว็บ
├── js/config.js                     ตั้งค่า: mode "live"/"mock", ชื่อเว็บ, ข้อความแจ้งเตือน
├── api/chat.js                      POST /api/chat (ฝั่งเซิร์ฟเวอร์)
├── api/_lib/llm.js                  เรียก OpenAI หรือ Gemini
├── api/_lib/supabase.js             อ่านข้อมูลจาก Supabase
├── api/_lib/plan.js                 Router, สร้าง query, Evidence Gate
├── api/_lib/prompts.js              ข้อความ prompt (แก้ถ้อยคำได้ที่นี่)
├── scripts/ingest.mjs               นำไฟล์คู่มือเข้า Supabase
├── scripts/search-test.mjs          ทดสอบการค้นคู่มือและดูคะแนน
├── scripts/dev-server.mjs           รันทดสอบบนเครื่อง
└── .env.example                     ตัวอย่างตัวแปรที่ต้องตั้ง
```

ไฟล์ SQL อยู่ในโฟลเดอร์ `../supabase/` และไฟล์คู่มืออยู่ใน `../knowledge/` (ข้อมูลจริง) กับ `../knowledge-test/` (ข้อมูลทดสอบ)

---

## ตั้งค่าครั้งแรก

ต้องมี **Node.js 20 ขึ้นไป** (ตรวจด้วย `node --version`)

### 1. Supabase

1. สร้างโปรเจกต์ที่ https://supabase.com (เลือก Region ที่ใกล้ เช่น Singapore)
2. **SQL Editor** รันไฟล์ตามลำดับ (วางทั้งไฟล์แล้วกด Run)
   1. `../supabase/schema.sql` ตารางปฏิทิน หลักสูตร การรับสมัคร ฝึกงาน อาจารย์ที่ปรึกษา ติดต่อ
   2. `../supabase/handbook.sql` ตารางคู่มือและฟังก์ชันค้นหา
   3. `../supabase/seed_test.sql` ข้อมูลทดสอบ (ข้ามได้ถ้าจะใส่ข้อมูลจริงเลย)
3. **Project Settings → API** เก็บค่า `Project URL`, `anon public` และ `service_role`

### 2. API key ของ AI (เลือกอย่างใดอย่างหนึ่ง)

- **OpenAI:** https://platform.openai.com → API keys (ต้องเติมเงินก่อน)
- **Gemini:** https://aistudio.google.com → Get API key

### 3. ไฟล์ `.env.local`

คัดลอก `.env.example` เป็น `.env.local` ในโฟลเดอร์นี้ แล้วใส่ค่าจริง
`.env.local` อยู่ใน `.gitignore` แล้ว จะไม่ถูกอัปโหลดขึ้น GitHub

### 4. นำคู่มือเข้า Supabase

```powershell
npm run ingest -- ../knowledge-test
```

จะได้ประมาณ 81 ก้อน คำสั่งนี้**ลบข้อมูลคู่มือเดิมในตารางทั้งหมด**แล้วใส่ใหม่ ใช้ทุกครั้งที่แก้ไฟล์คู่มือ (ต้องมี `SUPABASE_SERVICE_ROLE_KEY`)
ถ้าจะดูการแบ่งก้อนก่อนโดยไม่ส่งข้อมูล ใส่ `--dry-run` ต่อท้าย

ถ้าไม่มี service_role key ให้สร้างไฟล์ SQL แทน แล้วนำไปรันใน Supabase SQL Editor (หรือให้ Claude ที่เชื่อม Supabase ไว้นำเข้าให้):

```powershell
npm run ingest -- ../knowledge-test --sql-out out.sql
```

### 5. ทดสอบการค้นและตั้งค่าคะแนนขั้นต่ำ

```powershell
npm run search-test -- "ลาออก ขั้นตอน"
```

ดูคะแนน (score) ของก้อนที่ถูกและก้อนที่ไม่เกี่ยว แล้วตั้ง `MIN_DOC_SCORE` ใน `.env.local` ให้อยู่ระหว่างสองกลุ่มนั้น (ค่าเริ่มต้น 0.71 ซึ่งวัดกับ Gemini)
ถ้าใช้ OpenAI embedding คะแนนจะต่ำกว่า Gemini ต้องวัดและตั้งใหม่

### 6. รันบนเครื่อง

```powershell
npm run dev
```

เปิด http://localhost:3000 แล้วลองถาม เช่น "ตารางสอบซ้อนต้องแจ้งก่อนกี่วัน", "ภาคเรียนที่ 2 เปิดเรียนวันไหน", "ร้านอาหารแถวมอร้านไหนอร่อย"

---

## เอาขึ้น Vercel

1. อัปโหลดโฟลเดอร์ `uniwise-web` ขึ้น GitHub (ไฟล์ `.env.local` จะไม่ถูกอัปโหลด)
2. https://vercel.com → **Add New → Project** → เลือก repository
   - Framework Preset: **Other**, Build Command และ Output Directory: เว้นว่าง
   - ถ้าโค้ดอยู่ในโฟลเดอร์ย่อยของ repo ให้ตั้ง **Root Directory** เป็น `uniwise-web`
   - Project Name: `mbs-chatbot`
3. **Environment Variables** ใส่ค่าเดียวกับ `.env.local`
   **ยกเว้น `SUPABASE_SERVICE_ROLE_KEY` ห้ามใส่ใน Vercel** (ใช้เฉพาะสคริปต์ ingest บนเครื่อง)
4. กด **Deploy**

แก้ Environment Variables ภายหลังแล้วต้องกด **Redeploy** ค่าใหม่จึงจะมีผล

---

## เปลี่ยนเป็น Gemini

ใน `.env.local` และใน Vercel:

```
LLM_PROVIDER=gemini
GEMINI_API_KEY=...
GEMINI_MODEL=gemini-3.5-flash-lite
```

- ถ้าเปลี่ยนเฉพาะโมเดลที่ใช้ตอบ แต่ยังใช้ embedding เดิม ให้ตั้ง `EMBED_PROVIDER=openai` ไว้ ไม่ต้อง ingest ใหม่
- ถ้าเปลี่ยน embedding เป็น Gemini ด้วย ต้องรัน `npm run ingest` ใหม่ เพราะ vector จากคนละผู้ให้บริการเทียบกันไม่ได้
- ชื่อโมเดล Gemini เปลี่ยนบ่อย ตรวจชื่อที่ใช้ได้ใน Google AI Studio
- แผนฟรีของ Gemini มีโควตาต่อวันน้อย และ Google อาจนำข้อมูลไปปรับปรุงผลิตภัณฑ์ งานนิทรรศการควรเปิด billing

---

## แก้เนื้อหาและการตั้งค่า

- **คู่มือ:** แก้ไฟล์ใน `../knowledge/` แล้วรัน `npm run ingest -- ../knowledge` (สคริปต์จะหยุดถ้ายังมี `[กรอก: ...]`)
- **ข้อมูลตาราง:** แก้ใน Supabase → Table Editor มีผลทันที ไม่ต้อง deploy
- **ถ้อยคำ prompt:** `api/_lib/prompts.js`
- **คำถามตัวอย่างบนหน้าเว็บ:** `js/data.js` (ส่วน `QA` และ `SAMPLE_ORDER`)
- **ชื่อเว็บ ข้อความแจ้งเตือน:** `js/config.js` (แก้ `<title>` ใน `index.html` ให้ตรงด้วย)
- **โหมดตัวอย่าง (ไม่เรียกระบบหลังบ้าน):** ตั้ง `mode: 'mock'` ใน `js/config.js`
- **จำกัดการใช้งาน:** `RATE_LIMIT_PER_MIN` (ค่าเริ่มต้น 8 คำถามต่อนาทีต่อเครื่อง)

## โหมดบูธ (kiosk)

เปิด **https://mbs-chatbot.vercel.app/kiosk** บนจอที่บูธ

- ตัวอักษรใหญ่ ปุ่มคำถามตัวอย่างอยู่ด้านซ้าย พร้อม QR code ให้ผู้เข้าชมสแกนไปถามต่อบนมือถือ
- ปุ่ม **เต็มจอ** มุมบนขวา (หรือกด F11)
- ถ้าไม่มีใครแตะจอ 90 วินาที จะถามว่า "ยังใช้งานอยู่ไหม" แล้วนับถอยหลัง 10 วินาทีก่อนล้างแชทสำหรับคนถัดไป
  (แต่ละรอบนับเป็นผู้ใช้ใหม่ในสถิติ) ปรับเวลาได้ที่ `kioskIdleSec` และ `kioskCountdownSec` ใน `js/config.js`
- จำกัดคำถามต่อเครื่องตั้งไว้ 30 ต่อนาที (`RATE_LIMIT_PER_MIN` ใน Vercel) เพราะในงานทุกคนใช้ Wi‑Fi เดียวกัน

## ดูการใช้งาน (chat log)

ทุกคำถามถูกบันทึกในตาราง `chat_logs` ของ Supabase (ไม่เก็บ IP หรือข้อมูลส่วนตัว) อ่านได้เฉพาะใน Supabase Dashboard

- **ดูรายการ:** Table Editor → `chat_logs`
- **สรุปรายวัน:** SQL Editor → `select * from chat_stats;`
  ได้จำนวนคำถาม จำนวนคนใช้ (session) % ที่ตอบได้ จำนวนที่งดตอบ ตอบจาก cache เวลาตอบเฉลี่ย 👍 👎 และ error
- **คำถามที่ตอบไม่ได้บ่อย:** `select question, count(*) from chat_logs where not gate_pass group by 1 order by 2 desc;`
- **คำตอบที่ถูกกด 👎:** `select question, answer from chat_logs where feedback = -1 order by created_at desc;`
- **ปิดการบันทึก:** ตั้ง `CHAT_LOGGING=off` ใน Vercel แล้ว Redeploy

## Cache คำถามซ้ำ

คำถามเดิมภายใน 10 นาทีตอบจาก cache ทันที ไม่เรียก AI
ปรับเวลาด้วย `CACHE_TTL_SEC` (0 = ปิด) cache อยู่ในหน่วยความจำของ Vercel จึงหายเมื่อ deploy ใหม่
ถ้าแก้ข้อมูลใน Supabase คำตอบเดิมอาจค้างอยู่ได้ถึง 10 นาที

## แก้ปัญหา

| อาการ | ตรวจที่ |
|---|---|
| หน้าเว็บขึ้น "เชื่อมต่อระบบไม่สำเร็จ" | Vercel → Project → Logs ดูข้อความ error ของ `/api/chat` |
| `Missing environment variable ...` | ยังไม่ได้ใส่ตัวแปรนั้นใน Vercel หรือยังไม่ได้ Redeploy |
| งดตอบทุกคำถามเรื่องคู่มือ | ยังไม่ได้รัน ingest หรือ `MIN_DOC_SCORE` สูงเกินไป (ดูด้วย `npm run search-test`) |
| คำถามเรื่องวันที่หรือชื่องดตอบ | ตารางใน Supabase ยังไม่มีข้อมูลที่ตรงตัวกรอง |
| ขึ้นว่ามีผู้ใช้จำนวนมาก | โดนจำกัดจำนวนคำถาม หรือ OpenAI/Gemini ตอบ 429 (เครดิตหมดหรือเกินโควตา) |
