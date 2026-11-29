-- MBS ChatBot: ตารางข้อมูลเชิงโครงสร้างที่แชตบอตเรียกผ่าน REST API ของ Supabase
-- วิธีใช้: Supabase Dashboard → SQL Editor → วางทั้งไฟล์ → Run
-- ทุกตารางเปิดให้ "อ่านอย่างเดียว" กับ anon key (ใช้ในแชตบอต) ส่วนการแก้ไขทำผ่าน Dashboard หรือ Admin เท่านั้น

-- ปฏิทินการศึกษา (backend: calendar)
create table if not exists academic_calendar (
  id            bigserial primary key,
  academic_year text not null,          -- เช่น '2569'
  semester      int  not null,          -- 1, 2, 3 (ภาคฤดูร้อน)
  event         text not null,          -- เช่น 'เปิดภาคเรียน', 'ลงทะเบียนเรียน', 'สอบปลายภาค'
  start_date    date,
  end_date      date,
  note          text,
  source_url    text,
  updated_at    timestamptz not null default now()
);

-- หลักสูตรและสาขา (backend: program)
create table if not exists programs (
  id            bigserial primary key,
  major_code    text,                   -- รหัสสาขา เช่น 'bc'
  major_name    text not null,          -- เช่น 'คอมพิวเตอร์ธุรกิจ'
  degree        text,                   -- เช่น 'บธ.บ.'
  total_credits int,
  description   text,
  source_url    text,
  updated_at    timestamptz not null default now()
);

-- การรับสมัคร (backend: admission)
create table if not exists admissions (
  id            bigserial primary key,
  academic_year text,
  round_name    text not null,          -- เช่น 'รอบ 1 Portfolio'
  open_date     date,
  close_date    date,
  requirements  text,
  source_url    text,
  updated_at    timestamptz not null default now()
);

-- ฝึกงานและสหกิจศึกษา (backend: internship)
create table if not exists internships (
  id            bigserial primary key,
  type          text not null,          -- 'ฝึกงาน' หรือ 'สหกิจศึกษา'
  min_gpa       numeric(3,2),
  prep_hours    int,
  period        text,
  requirements  text,
  contact       text,
  source_url    text,
  updated_at    timestamptz not null default now()
);

-- อาจารย์ที่ปรึกษา (backend: advisor)
create table if not exists advisors (
  id            bigserial primary key,
  major_name    text not null,
  year_level    int,                    -- ชั้นปี
  advisor_name  text not null,
  room          text,
  email         text,
  updated_at    timestamptz not null default now()
);

-- ช่องทางติดต่อหน่วยงาน (backend: contact)
create table if not exists contacts (
  id            bigserial primary key,
  unit          text not null,          -- เช่น 'ฝ่ายวิชาการ'
  phone         text,
  email         text,
  hours         text,
  location      text,
  updated_at    timestamptz not null default now()
);

-- เปิด Row Level Security และอนุญาตให้อ่านอย่างเดียว
do $$
declare t text;
begin
  foreach t in array array['academic_calendar','programs','admissions','internships','advisors','contacts'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "public read" on %I', t);
    execute format('create policy "public read" on %I for select to anon, authenticated using (true)', t);
  end loop;
end $$;
