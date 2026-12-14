-- MBS ChatBot: หลังบ้าน (/admin) แก้ตารางข้อมูลและคู่มือการเรียน
-- วิธีใช้: Supabase → SQL Editor → วางทั้งไฟล์ → Run (รันหลัง schema.sql, handbook.sql)
-- รันซ้ำได้ ไม่ลบข้อมูลเดิม
--
-- สิทธิ์: ผู้ที่ล็อกอิน (Supabase Auth) และมีอีเมลอยู่ในตาราง admins เท่านั้นที่เขียนได้
-- เพิ่มแอดมิน: Authentication → Users → Add user แล้วรัน
--   insert into admins (email) values ('someone@example.com');

-- ---------- แอดมิน ----------
create table if not exists admins (
  email     text primary key,
  added_at  timestamptz not null default now()
);
alter table admins enable row level security;   -- ไม่มี policy: อ่านตรง ๆ ไม่ได้ ใช้ผ่าน is_admin() เท่านั้น

create or replace function is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from admins
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke all on function is_admin() from public;
grant execute on function is_admin() to authenticated;   -- คืนค่าแค่ว่า "ฉันเป็นแอดมินไหม" ไม่เปิดเผยรายชื่อ

-- ---------- ตารางข้อมูล 6 ตาราง: แอดมินเพิ่ม แก้ ลบได้ ----------
do $$
declare t text;
begin
  foreach t in array array['academic_calendar','programs','admissions','internships','advisors','contacts'] loop
    execute format('drop policy if exists "admin write" on %I', t);
    execute format('create policy "admin write" on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

-- ---------- คู่มือการเรียน: ต้นฉบับ ----------
-- 1 แถว = 1 เรื่อง (เดิมคือ 1 ไฟล์ .md ในโฟลเดอร์ knowledge/)
-- slug ตรงกับ handbook_chunks.source
create table if not exists handbook_docs (
  id          bigserial primary key,
  slug        text not null unique,
  title       text not null,
  content     text not null,
  searchable  boolean not null default true,   -- false = โน้ตสำหรับคนแก้ข้อมูล บอตไม่นำไปตอบ
  updated_at  timestamptz not null default now(),
  updated_by  text
);

-- ประวัติการแก้ไข: เก็บทุกครั้งที่บันทึก (ลบเรื่องแล้วประวัติยังอยู่)
create table if not exists handbook_revisions (
  id        bigserial primary key,
  doc_id    bigint references handbook_docs(id) on delete set null,
  slug      text not null,
  title     text not null,
  content   text not null,
  saved_at  timestamptz not null default now(),
  saved_by  text
);
create index if not exists handbook_revisions_doc_idx on handbook_revisions (doc_id, saved_at desc);

alter table handbook_docs enable row level security;
alter table handbook_revisions enable row level security;
drop policy if exists "admin all" on handbook_docs;
create policy "admin all" on handbook_docs for all to authenticated using (is_admin()) with check (is_admin());
drop policy if exists "admin read" on handbook_revisions;
create policy "admin read" on handbook_revisions for select to authenticated using (is_admin());
drop policy if exists "admin append" on handbook_revisions;   -- เพิ่มได้อย่างเดียว แก้หรือลบประวัติไม่ได้
create policy "admin append" on handbook_revisions for insert to authenticated with check (is_admin());

drop policy if exists "admin write" on handbook_chunks;
create policy "admin write" on handbook_chunks for all to authenticated using (is_admin()) with check (is_admin());

-- บันทึกเรื่องหนึ่งเรื่องพร้อมก้อนค้นหาในคราวเดียว (สำเร็จทั้งหมดหรือไม่เปลี่ยนอะไรเลย)
--   p_id null = เรื่องใหม่
--   p_expected_updated_at = updated_at ตอนเปิดแก้ ถ้ามีคนอื่นบันทึกก่อน จะไม่ทับ (error 40001)
--   p_chunks = [{ heading, content, embedding: "[0.1,...]" }, ...]
create or replace function save_handbook_doc(
  p_id bigint,
  p_slug text,
  p_title text,
  p_content text,
  p_searchable boolean,
  p_chunks jsonb,
  p_expected_updated_at timestamptz default null
)
returns handbook_docs
language plpgsql
security invoker
set search_path = public, extensions
as $$
declare
  v_doc handbook_docs;
  v_old_slug text;
  v_user text := auth.jwt() ->> 'email';
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;

  if p_id is null then
    insert into handbook_docs (slug, title, content, searchable, updated_by)
    values (p_slug, p_title, p_content, p_searchable, v_user)
    returning * into v_doc;
  else
    select slug into v_old_slug from handbook_docs where id = p_id for update;
    if not found then
      raise exception 'doc not found' using errcode = 'P0002';
    end if;
    if p_expected_updated_at is not null
       and (select updated_at from handbook_docs where id = p_id) <> p_expected_updated_at then
      raise exception 'changed by someone else' using errcode = '40001';
    end if;
    update handbook_docs
       set slug = p_slug, title = p_title, content = p_content, searchable = p_searchable,
           updated_at = now(), updated_by = v_user
     where id = p_id
    returning * into v_doc;
    delete from handbook_chunks where source = v_old_slug;
  end if;

  delete from handbook_chunks where source = p_slug;
  if p_searchable then
    insert into handbook_chunks (source, topic, heading, content, embedding)
    select p_slug, p_title, c ->> 'heading', c ->> 'content', (c ->> 'embedding')::extensions.vector
    from jsonb_array_elements(coalesce(p_chunks, '[]'::jsonb)) as c;
  end if;

  insert into handbook_revisions (doc_id, slug, title, content, saved_by)
  values (v_doc.id, p_slug, p_title, p_content, v_user);

  return v_doc;
end;
$$;

create or replace function delete_handbook_doc(p_id bigint)
returns boolean
language plpgsql
security invoker
set search_path = public
as $$
declare v_slug text;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  delete from handbook_docs where id = p_id returning slug into v_slug;
  if v_slug is null then return false; end if;
  delete from handbook_chunks where source = v_slug;
  return true;
end;
$$;

revoke all on function save_handbook_doc(bigint, text, text, text, boolean, jsonb, timestamptz) from public;
revoke all on function delete_handbook_doc(bigint) from public;
grant execute on function save_handbook_doc(bigint, text, text, text, boolean, jsonb, timestamptz) to authenticated;
grant execute on function delete_handbook_doc(bigint) to authenticated;

-- ---------- PDF ต้นฉบับสำหรับ "สร้างเรื่องจาก PDF" ----------
-- ที่เก็บไฟล์แบบส่วนตัว อัปโหลดและเปิดอ่านได้เฉพาะแอดมิน ไฟล์ละไม่เกิน 20 MB
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('handbook-sources', 'handbook-sources', false, 20971520, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 20971520, allowed_mime_types = array['application/pdf'];

drop policy if exists "admin upload handbook sources" on storage.objects;
create policy "admin upload handbook sources" on storage.objects for insert to authenticated
  with check (bucket_id = 'handbook-sources' and public.is_admin());
drop policy if exists "admin read handbook sources" on storage.objects;
create policy "admin read handbook sources" on storage.objects for select to authenticated
  using (bucket_id = 'handbook-sources' and public.is_admin());

-- ---------- ผูก PDF ต้นฉบับกับเรื่องในคู่มือ ----------
-- source_pdf = ชื่อไฟล์ใน bucket handbook-sources, source_pdf_name = ชื่อไฟล์เดิมที่อัปโหลด
alter table handbook_docs add column if not exists source_pdf text;
alter table handbook_docs add column if not exists source_pdf_name text;

-- แอดมินลบไฟล์ได้ (ใช้ลบ PDF ที่อัปโหลดแล้วไม่ได้ผูกกับเรื่องไหน)
drop policy if exists "admin delete handbook sources" on storage.objects;
create policy "admin delete handbook sources" on storage.objects for delete to authenticated
  using (bucket_id = 'handbook-sources' and public.is_admin());

-- PDF ที่อัปโหลดเกิน 1 วันแล้วไม่ได้ผูกกับเรื่องใด (ร่างที่ไม่ได้บันทึก หรือเรื่องที่ถูกลบ/เปลี่ยนไฟล์)
create or replace function stale_handbook_pdfs()
returns setof text
language sql
stable
security invoker
set search_path = public, storage
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'handbook-sources'
    and o.created_at < now() - interval '1 day'
    and not exists (select 1 from public.handbook_docs d where d.source_pdf = o.name)
  limit 100;
$$;
revoke all on function stale_handbook_pdfs() from public;
grant execute on function stale_handbook_pdfs() to authenticated;

-- ---------- ร่างจาก PDF ที่ AI อ่านในเบื้องหลัง ----------
-- 1 แถว = PDF 1 ไฟล์ที่สั่งให้ AI ร่าง ลบแถวเมื่อบันทึกร่างเป็นเรื่องแล้ว หรือเมื่อกดลบร่าง
create table if not exists handbook_drafts (
  id           bigserial primary key,
  pdf_path     text not null,                -- ชื่อไฟล์ใน bucket handbook-sources
  pdf_name     text not null,                -- ชื่อไฟล์เดิมที่อัปโหลด
  hint         text,                         -- หมายเหตุที่เจ้าหน้าที่บอก AI
  status       text not null default 'reading' check (status in ('reading', 'ready', 'failed')),
  draft        text,
  error        text,
  created_by   text default (auth.jwt() ->> 'email'),
  created_at   timestamptz not null default now(),
  finished_at  timestamptz
);
alter table handbook_drafts enable row level security;
drop policy if exists "admin all" on handbook_drafts;
create policy "admin all" on handbook_drafts for all to authenticated using (is_admin()) with check (is_admin());

-- PDF ที่ร่างยังใช้อยู่ไม่ถือว่าค้าง
create or replace function stale_handbook_pdfs()
returns setof text
language sql
stable
security invoker
set search_path = public, storage
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'handbook-sources'
    and o.created_at < now() - interval '1 day'
    and not exists (select 1 from public.handbook_docs d where d.source_pdf = o.name)
    and not exists (select 1 from public.handbook_drafts r where r.pdf_path = o.name)
  limit 100;
$$;

-- ---------- สถิติการใช้งาน (หน้า /admin → สถิติการใช้งาน) ----------
-- แอดมินอ่าน chat_logs ได้ (คนทั่วไปยังอ่านไม่ได้เหมือนเดิม)
drop policy if exists "admin read" on chat_logs;
create policy "admin read" on chat_logs for select to authenticated using (is_admin());

-- สรุปรายวันตามเวลาไทย ย้อนหลัง p_days วัน
-- ai_calls = จำนวนครั้งที่เรียกโมเดลตอบโดยประมาณ (ใช้เทียบกับโควตา RPD ของ Gemini):
--   ตอบจากคู่มือ/ตาราง = 2 ครั้ง (Router + ตอบ), งดตอบหรือขัดข้อง = 1 ครั้ง, ทักทายหรือตอบจาก cache = 0
--   ผู้ใช้กดหยุด (route stopped) = 2 ครั้งถ้าเริ่มเขียนคำตอบแล้ว ไม่อย่างนั้น 1 ครั้ง
-- answered = คำถามที่มีหลักฐานให้ตอบ (ผ่าน Evidence Gate) ไม่นับคำทักทายและที่ผู้ใช้กดหยุด
--   (หน้า Admin หารด้วยจำนวนคำถามที่ไม่ใช่คำทักทายหรือกดหยุดเหมือนกัน)
-- เพิ่มคอลัมน์ stopped (ธันวาคม 2569): ชนิดผลลัพธ์เปลี่ยน จึงต้อง drop ก่อน
drop function if exists admin_daily_stats(int);
create function admin_daily_stats(p_days int default 30)
returns table (
  day date, questions int, sessions int, document int, api int, hybrid int, chat int, abstain int, errors int,
  answered int, cached int, thumbs_up int, thumbs_down int, avg_ms int, ai_calls int, stopped int
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    (created_at at time zone 'Asia/Bangkok')::date,
    count(*)::int,
    count(distinct session_id)::int,
    count(*) filter (where route = 'document')::int,
    count(*) filter (where route = 'api')::int,
    count(*) filter (where route = 'hybrid')::int,
    count(*) filter (where route = 'chat')::int,
    count(*) filter (where route = 'abstain')::int,
    count(*) filter (where route = 'error' or error is not null)::int,
    count(*) filter (where gate_pass and route not in ('chat', 'stopped'))::int,
    count(*) filter (where cached)::int,
    count(*) filter (where feedback = 1)::int,
    count(*) filter (where feedback = -1)::int,
    round(avg(latency_ms) filter (where not cached and route not in ('chat', 'stopped')))::int,
    sum(case when cached or route = 'chat' then 0
             when route in ('abstain', 'error') then 1
             when route = 'stopped' and coalesce(answer, '') = '' then 1
             else 2 end)::int,
    count(*) filter (where route = 'stopped')::int
  from chat_logs
  where created_at >= (date_trunc('day', now() at time zone 'Asia/Bangkok') - make_interval(days => greatest(least(p_days, 366), 1) - 1)) at time zone 'Asia/Bangkok'
  group by 1
  order by 1;
$$;
revoke all on function admin_daily_stats(int) from public;
revoke execute on function admin_daily_stats(int) from anon;
grant execute on function admin_daily_stats(int) to authenticated;
