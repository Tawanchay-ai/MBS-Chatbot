-- MBS ChatBot: ข้อมูลเชิงโครงสร้างชุดที่ 2 (นำเข้าจากไฟล์ SQL ของระบบเดิมของคณะ เมื่อ 3 ธันวาคม 2569)
-- รายวิชา รายละเอียดหลักสูตรทุกระดับ กำหนดการ TCAS และขั้นตอนฝึกงาน
-- เก็บเป็นตารางแทนคู่มือ: แชตบอตค้นจากรหัส ชื่อ และคำสำคัญ จึงไม่ต้องสร้าง embedding
-- วิธีใช้: Supabase Dashboard → SQL Editor → วางทั้งไฟล์ → Run (รันซ้ำได้)
-- ข้อมูลอยู่ในโฟลเดอร์ supabase/data/*.json

-- หลักสูตร: เพิ่มรายละเอียด และรองรับปริญญาโท ปริญญาเอก (backend: program)
alter table programs
  add column if not exists degree_level           text,   -- ปริญญาตรี | ปริญญาโท | ปริญญาเอก
  add column if not exists aliases                text,   -- ชื่ออื่นที่ใช้เรียก เช่น MBA, ป.โทบัญชี
  add column if not exists curriculum_name        text,
  add column if not exists curriculum_year        text,   -- ปี พ.ศ. ของเล่มหลักสูตร
  add column if not exists study_period           text,
  add column if not exists tuition_per_semester   text,
  add column if not exists total_tuition          text,
  add column if not exists teaching_language      text,
  add column if not exists admission_info         text,
  add column if not exists study_plans            text,   -- แผนการเรียนและโครงสร้างหน่วยกิต
  add column if not exists admission_requirements text,
  add column if not exists objectives             text,
  add column if not exists careers                text;
update programs set degree_level = 'ปริญญาตรี' where degree_level is null;

-- รายวิชา (backend: course) 1 แถว = 1 วิชาในระดับนั้น วิชาที่หลายสาขาเรียนร่วมกันรวมเป็นแถวเดียว
create table if not exists courses (
  id             bigserial primary key,
  degree_level   text not null,          -- ปริญญาตรี | ปริญญาโท | ปริญญาเอก
  course_code    text not null,          -- ไม่มีช่องว่าง เช่น '0900102'
  course_name_th text not null,
  course_name_en text,
  credits        text,                   -- เช่น '3(3-0-6)'
  majors         text,                   -- สาขาที่เปิดสอน และหมวดวิชา
  prerequisite   text,
  assessment     text,                   -- เช่น 'S/U (ผ่าน/ไม่ผ่าน)'
  description_th text,
  description_en text,
  updated_at     timestamptz not null default now()
);
create index if not exists courses_code_idx on courses (course_code);

-- กำหนดการรับสมัครแยกรอบ โควตา และกิจกรรม (backend: tcas)
create table if not exists admission_schedule (
  id            bigserial primary key,
  academic_year text,                    -- ปีการศึกษาที่เข้าเรียน เช่น '2570'
  round_name    text not null,           -- เช่น 'รอบที่ 1 Portfolio'
  quota         text,                    -- เช่น 'โควตาเด็กดีมีที่เรียน'
  activity      text not null,           -- รับสมัคร | สอบสัมภาษณ์ | ประกาศผล | ยืนยันสิทธิ์ | สละสิทธิ์ | ประกาศผู้มีสิทธิ์เข้าศึกษา | รายงานตัวเข้าศึกษา
  start_date    date,
  end_date      date,
  note          text,
  source_url    text,
  updated_at    timestamptz not null default now()
);

-- ฝึกงานและสหกิจ: ขั้นตอน เอกสาร และรอบเวลา (backend: internship)
alter table internships
  add column if not exists steps     text,
  add column if not exists documents text,
  add column if not exists schedule  text;

-- อ่านได้ทุกคน แก้ได้เฉพาะแอดมิน (เหมือนตารางอื่น)
do $$
declare t text;
begin
  foreach t in array array['courses','admission_schedule'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists "public read" on %I', t);
    execute format('create policy "public read" on %I for select to anon, authenticated using (true)', t);
    execute format('drop policy if exists "admin write" on %I', t);
    execute format('create policy "admin write" on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
    execute format('grant select on %I to anon, authenticated', t);
    execute format('grant insert, update, delete on %I to authenticated', t);
    execute format('grant usage on sequence %I to authenticated', t || '_id_seq');
  end loop;
end $$;
