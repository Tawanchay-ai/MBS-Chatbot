// Site settings. Change these without touching the app code.
window.MBS_CONFIG = {
  // ชื่อที่แสดงบนหัวเว็บและแท็บเบราว์เซอร์
  appName: 'MBS ChatBot',
  tagline: 'ถามเรื่องเรียนได้ทุกเรื่อง',

  // "mock" = ใช้คำตอบตัวอย่างใน js/data.js (ยังไม่เชื่อมระบบหลังบ้าน)
  // "live" = เรียก /api/chat (ระบบจริง: Supabase + OpenAI/Gemini)
  mode: 'live',

  // จำกัดความยาวคำถาม (ตัวอักษร)
  maxQuestionLength: 500,

  // ความเร็วของแต่ละขั้นในโหมดตัวอย่าง (มิลลิวินาที)
  mockStepMs: 520,

  // โหมดบูธ (เปิดที่ /kiosk): ไม่มีการแตะหน้าจอกี่วินาทีจึงถามว่ายังใช้อยู่ไหม แล้วนับถอยหลังก่อนเริ่มใหม่
  kioskIdleSec: 90,
  kioskCountdownSec: 10,
};
