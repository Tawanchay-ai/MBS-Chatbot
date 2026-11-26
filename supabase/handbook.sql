-- MBS ChatBot: ฐานความรู้ "คู่มือการเรียน" สำหรับค้นแบบไฮบริด (ความหมาย + คำสำคัญ)
-- วิธีใช้: Supabase → SQL Editor → วางทั้งไฟล์ → Run (รันหลัง schema.sql)
-- ขนาด vector 768 ใช้ได้ทั้ง OpenAI (text-embedding-3-small) และ Gemini (gemini-embedding-001)
-- ถ้าเปลี่ยนผู้ให้บริการ embedding ต้องรันสคริปต์ ingest ใหม่ทั้งหมด

create extension if not exists vector with schema extensions;

create table if not exists handbook_chunks (
  id          bigserial primary key,
  source      text not null,          -- ชื่อไฟล์ต้นทาง เช่น '05-กรณีตารางสอบซ้อน'
  topic       text,                   -- หัวข้อหลักของไฟล์
  heading     text not null,          -- หัวข้อย่อย เช่น 'การดำเนินการกรณีตารางสอบซ้อน: ขั้นตอน'
  content     text not null,          -- ข้อความของก้อน (รวมหัวข้อย่อยแล้ว)
  embedding   extensions.vector(768) not null,
  updated_at  timestamptz not null default now()
);

create index if not exists handbook_chunks_embedding_idx
  on handbook_chunks using hnsw (embedding extensions.vector_cosine_ops);

-- อ่านได้อย่างเดียวด้วย anon key; เขียนได้เฉพาะ service_role (สคริปต์ ingest)
alter table handbook_chunks enable row level security;
drop policy if exists "public read" on handbook_chunks;
create policy "public read" on handbook_chunks for select to anon, authenticated using (true);

-- ค้นแบบไฮบริด: score = ความคล้ายเชิงความหมาย + 0.1 × สัดส่วนคำสำคัญที่พบ (คำสำคัญเป็นโบนัส ไม่หักคะแนน)
-- (ภาษาไทยไม่มีตัวตัดคำใน Postgres จึงนับคำสำคัญด้วยการค้นข้อความแทน full-text search)
create or replace function match_handbook(
  query_embedding extensions.vector(768),
  terms text[] default '{}',
  match_count int default 4
)
returns table (
  id bigint, source text, heading text, content text,
  vector_score float, keyword_score float, score float
)
language sql stable
set search_path = public, extensions
as $$
  with scored as (
    select
      c.id, c.source, c.heading, c.content,
      1 - (c.embedding <=> query_embedding) as vector_score,
      (
        select count(*)::float
        from unnest(terms) as t
        where length(t) > 0 and c.content ilike '%' || t || '%'
      ) / greatest(coalesce(array_length(terms, 1), 0), 1) as keyword_score
    from handbook_chunks c
  )
  select id, source, heading, content, vector_score, keyword_score,
         vector_score + 0.1 * keyword_score as score
  from scored
  order by score desc
  limit least(greatest(match_count, 1), 10);
$$;
