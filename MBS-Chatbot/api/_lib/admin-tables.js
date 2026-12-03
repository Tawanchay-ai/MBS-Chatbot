// Tables the admin page can edit, with Thai labels and field types.
// The server validates every write against this list; the admin page builds its forms from it.
//   type: text | longtext | int | number | date | url | email
//   list: true = shown as a column in the table view

export const TABLES = {
  academic_calendar: {
    label: 'ปฏิทินการศึกษา',
    order: 'academic_year.desc,semester.asc,start_date.asc',
    columns: [
      { name: 'academic_year', label: 'ปีการศึกษา', type: 'text', required: true, list: true, hint: 'เช่น 2569' },
      { name: 'semester', label: 'ภาคเรียน', type: 'int', required: true, list: true, hint: '1, 2 หรือ 3 (ภาคฤดูร้อน)' },
      { name: 'event', label: 'กิจกรรม', type: 'text', required: true, list: true, hint: 'เช่น เปิดภาคเรียน, สอบปลายภาค' },
      { name: 'start_date', label: 'วันเริ่ม', type: 'date', list: true },
      { name: 'end_date', label: 'วันสิ้นสุด', type: 'date', list: true },
      { name: 'note', label: 'หมายเหตุ', type: 'longtext' },
      { name: 'source_url', label: 'ลิงก์แหล่งที่มา', type: 'url' },
    ],
  },
  programs: {
    label: 'หลักสูตรและสาขา',
    order: 'degree_level.desc,major_name.asc',
    columns: [
      { name: 'degree_level', label: 'ระดับ', type: 'text', required: true, list: true, hint: 'ปริญญาตรี, ปริญญาโท หรือ ปริญญาเอก' },
      { name: 'major_name', label: 'ชื่อสาขา', type: 'text', required: true, list: true, hint: 'เช่น คอมพิวเตอร์ธุรกิจ' },
      { name: 'major_code', label: 'รหัสสาขา', type: 'text', hint: 'เช่น bc' },
      { name: 'degree', label: 'ชื่อปริญญา', type: 'text', list: true, hint: 'เช่น บธ.บ.' },
      { name: 'aliases', label: 'ชื่ออื่นที่ใช้เรียก', type: 'longtext', hint: 'คั่นด้วยจุลภาค เช่น MBA, ป.โทบริหาร' },
      { name: 'curriculum_name', label: 'ชื่อหลักสูตร', type: 'text' },
      { name: 'curriculum_year', label: 'หลักสูตรปี พ.ศ.', type: 'text' },
      { name: 'study_period', label: 'ระยะเวลาเรียน', type: 'text', hint: 'เช่น 4 ปี' },
      { name: 'tuition_per_semester', label: 'ค่าเรียนต่อภาคเรียน', type: 'longtext', list: true },
      { name: 'total_tuition', label: 'ค่าเรียนตลอดหลักสูตร', type: 'longtext' },
      { name: 'teaching_language', label: 'ภาษาที่ใช้สอน', type: 'longtext' },
      { name: 'total_credits', label: 'หน่วยกิตรวม', type: 'int' },
      { name: 'description', label: 'รายละเอียด', type: 'longtext' },
      { name: 'admission_info', label: 'การรับเข้า', type: 'longtext' },
      { name: 'study_plans', label: 'แผนการเรียนและโครงสร้างหน่วยกิต', type: 'longtext' },
      { name: 'admission_requirements', label: 'คุณสมบัติผู้สมัคร', type: 'longtext' },
      { name: 'objectives', label: 'วัตถุประสงค์', type: 'longtext' },
      { name: 'careers', label: 'อาชีพหลังจบ', type: 'longtext' },
      { name: 'source_url', label: 'ลิงก์แหล่งที่มา', type: 'url' },
    ],
  },
  courses: {
    label: 'รายวิชา',
    order: 'degree_level.desc,course_code.asc',
    columns: [
      { name: 'degree_level', label: 'ระดับ', type: 'text', required: true, list: true, hint: 'ปริญญาตรี, ปริญญาโท หรือ ปริญญาเอก' },
      { name: 'course_code', label: 'รหัสวิชา', type: 'text', required: true, list: true, hint: 'ตัวเลขไม่มีช่องว่าง เช่น 0900102' },
      { name: 'course_name_th', label: 'ชื่อวิชา (ไทย)', type: 'text', required: true, list: true },
      { name: 'course_name_en', label: 'ชื่อวิชา (อังกฤษ)', type: 'text' },
      { name: 'credits', label: 'หน่วยกิต', type: 'text', list: true, hint: 'เช่น 3(3-0-6)' },
      { name: 'majors', label: 'สาขาที่เปิดสอน', type: 'longtext' },
      { name: 'prerequisite', label: 'วิชาบังคับก่อน', type: 'text' },
      { name: 'assessment', label: 'การวัดผล', type: 'text', hint: 'เช่น S/U (ผ่าน/ไม่ผ่าน)' },
      { name: 'description_th', label: 'คำอธิบายรายวิชา (ไทย)', type: 'longtext' },
      { name: 'description_en', label: 'คำอธิบายรายวิชา (อังกฤษ)', type: 'longtext' },
    ],
  },
  admissions: {
    label: 'การรับสมัคร',
    order: 'open_date.asc',
    columns: [
      { name: 'round_name', label: 'รอบ', type: 'text', required: true, list: true, hint: 'เช่น รอบ 1 Portfolio' },
      { name: 'academic_year', label: 'ปีการศึกษา', type: 'text', list: true, hint: 'เช่น 2570' },
      { name: 'open_date', label: 'วันเปิดรับ', type: 'date', list: true },
      { name: 'close_date', label: 'วันปิดรับ', type: 'date', list: true },
      { name: 'requirements', label: 'คุณสมบัติ / เงื่อนไข', type: 'longtext' },
      { name: 'source_url', label: 'ลิงก์แหล่งที่มา', type: 'url' },
    ],
  },
  admission_schedule: {
    label: 'กำหนดการ TCAS',
    order: 'start_date.asc.nullslast',
    columns: [
      { name: 'academic_year', label: 'ปีการศึกษาที่เข้าเรียน', type: 'text', list: true, hint: 'เช่น 2570' },
      { name: 'round_name', label: 'รอบ', type: 'text', required: true, list: true, hint: 'เช่น รอบที่ 1 Portfolio' },
      { name: 'quota', label: 'โควตา', type: 'text', list: true, hint: 'เช่น โควตาเด็กดีมีที่เรียน' },
      { name: 'activity', label: 'กิจกรรม', type: 'text', required: true, list: true, hint: 'เช่น สอบสัมภาษณ์, ประกาศผล, ยืนยันสิทธิ์' },
      { name: 'start_date', label: 'วันเริ่ม', type: 'date', list: true },
      { name: 'end_date', label: 'วันสิ้นสุด', type: 'date', list: true },
      { name: 'note', label: 'หมายเหตุ', type: 'longtext' },
      { name: 'source_url', label: 'ลิงก์แหล่งที่มา', type: 'url' },
    ],
  },
  internships: {
    label: 'ฝึกงานและสหกิจ',
    order: 'type.asc',
    columns: [
      { name: 'type', label: 'ประเภท', type: 'text', required: true, list: true, hint: 'ฝึกงาน หรือ สหกิจศึกษา' },
      { name: 'min_gpa', label: 'เกรดเฉลี่ยขั้นต่ำ', type: 'number', list: true, hint: 'เช่น 2.00' },
      { name: 'prep_hours', label: 'ชั่วโมงเตรียมความพร้อม', type: 'int', list: true },
      { name: 'period', label: 'ช่วงเวลา', type: 'text', list: true },
      { name: 'requirements', label: 'เงื่อนไข', type: 'longtext' },
      { name: 'steps', label: 'ขั้นตอนการยื่น', type: 'longtext' },
      { name: 'documents', label: 'เอกสารที่ใช้', type: 'longtext' },
      { name: 'schedule', label: 'รอบเวลายื่นเรื่องและฝึก', type: 'longtext' },
      { name: 'contact', label: 'ติดต่อ', type: 'text' },
      { name: 'source_url', label: 'ลิงก์แหล่งที่มา', type: 'url' },
    ],
  },
  advisors: {
    label: 'อาจารย์',
    order: 'role.asc,degree_level.desc,id.asc',
    columns: [
      { name: 'role', label: 'บทบาท', type: 'text', required: true, list: true, hint: 'อาจารย์ที่ปรึกษา หรือ อาจารย์ผู้รับผิดชอบหลักสูตร' },
      { name: 'degree_level', label: 'ระดับ', type: 'text', list: true, hint: 'ปริญญาตรี, ปริญญาโท หรือ ปริญญาเอก' },
      { name: 'major_name', label: 'สาขาหรือหลักสูตร', type: 'text', required: true, list: true },
      { name: 'program_name_en', label: 'ชื่อหลักสูตร (อังกฤษ)', type: 'text' },
      { name: 'year_level', label: 'ชั้นปี', type: 'int', list: true, hint: 'เฉพาะอาจารย์ที่ปรึกษา' },
      { name: 'advisor_name', label: 'ชื่ออาจารย์', type: 'longtext', required: true, list: true, hint: 'หลายคนคั่นด้วยจุลภาค' },
      { name: 'room', label: 'ห้อง', type: 'text' },
      { name: 'email', label: 'อีเมล', type: 'email' },
      { name: 'note', label: 'หมายเหตุ', type: 'longtext' },
      { name: 'source_url', label: 'ลิงก์แหล่งที่มา', type: 'url' },
    ],
  },
  contacts: {
    label: 'ช่องทางติดต่อ',
    order: 'unit.asc',
    columns: [
      { name: 'unit', label: 'หน่วยงาน', type: 'text', required: true, list: true, hint: 'เช่น ฝ่ายวิชาการ' },
      { name: 'phone', label: 'โทรศัพท์', type: 'text', list: true },
      { name: 'email', label: 'อีเมล', type: 'email', list: true },
      { name: 'hours', label: 'เวลาทำการ', type: 'text' },
      { name: 'location', label: 'ที่ตั้ง', type: 'text' },
    ],
  },
};

export class InputError extends Error {}

// Turns form input into a row the database accepts. Unknown fields are dropped; empty fields become null.
export function cleanRow(table, input, { partial = false } = {}) {
  const spec = TABLES[table];
  if (!spec) throw new InputError('ไม่รู้จักตารางนี้');
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new InputError('ข้อมูลไม่ถูกต้อง');
  const row = {};
  for (const col of spec.columns) {
    if (!(col.name in input)) {
      if (!partial && col.required) throw new InputError(`กรุณากรอก "${col.label}"`);
      continue;
    }
    const raw = input[col.name];
    const text = raw === null || raw === undefined ? '' : String(raw).trim();
    if (!text) {
      if (col.required) throw new InputError(`กรุณากรอก "${col.label}"`);
      row[col.name] = null;
      continue;
    }
    if (text.length > (col.type === 'longtext' ? 5000 : 500)) throw new InputError(`"${col.label}" ยาวเกินไป`);
    row[col.name] = parseValue(col, text);
  }
  return row;
}

function parseValue(col, text) {
  switch (col.type) {
    case 'int': {
      const n = Number(text);
      if (!Number.isInteger(n)) throw new InputError(`"${col.label}" ต้องเป็นจำนวนเต็ม`);
      return n;
    }
    case 'number': {
      const n = Number(text);
      if (!Number.isFinite(n)) throw new InputError(`"${col.label}" ต้องเป็นตัวเลข`);
      return n;
    }
    case 'date': {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
        throw new InputError(`"${col.label}" ต้องเป็นวันที่ (ปี ค.ศ.-เดือน-วัน)`);
      }
      return text;
    }
    case 'url':
      if (!/^https?:\/\/\S+$/i.test(text)) throw new InputError(`"${col.label}" ต้องขึ้นต้นด้วย http:// หรือ https://`);
      return text;
    case 'email':
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw new InputError(`"${col.label}" ไม่ใช่อีเมลที่ถูกต้อง`);
      return text;
    default:
      return text;
  }
}

// Handbook document names: shown to editors and stored as handbook_chunks.source.
export function cleanSlug(raw) {
  const slug = String(raw || '').trim().replace(/\s+/g, '-');
  if (!slug) throw new InputError('กรุณาตั้งชื่อเรื่อง (รหัส)');
  if (slug.length > 80) throw new InputError('ชื่อเรื่อง (รหัส) ยาวเกิน 80 ตัวอักษร');
  if (!/^[\p{L}\p{M}\p{N}._-]+$/u.test(slug)) throw new InputError('ชื่อเรื่อง (รหัส) ใช้ได้เฉพาะตัวอักษร ตัวเลข - _ .');
  return slug;
}
