-- MBS ChatBot: บันทึกการใช้งานและความเห็น 👍/👎
-- ไม่เก็บข้อมูลส่วนตัว: ไม่มี IP ไม่มีชื่อ มีแค่รหัสสุ่มต่อการเปิดหน้าเว็บ (session_id)
-- เขียนได้ผ่านฟังก์ชัน log_chat และ set_feedback เท่านั้น อ่านได้เฉพาะใน Supabase Dashboard
-- วิธีใช้: Supabase → SQL Editor → วางทั้งไฟล์ → Run

create table if not exists chat_logs (
  id              uuid primary key default gen_random_uuid(),
  created_at      timestamptz not null default now(),
  session_id      text,                 -- รหัสสุ่มต่อแท็บเบราว์เซอร์ ใช้นับจำนวนคนใช้
  question        text not null,
  route           text,                 -- document | api | hybrid | abstain | chat (ทักทาย) | stopped (ผู้ใช้กดหยุด) | error
  backends        text[],
  gate_pass       boolean,              -- ผ่าน Evidence Gate (มีหลักฐาน) หรือไม่
  evidence_count  int,
  answer          text,
  latency_ms      int,
  cached          boolean not null default false,
  error           text,
  feedback        smallint,             -- 1 = ตอบตรง, -1 = ไม่ตรง, null = ไม่ได้กด
  feedback_at     timestamptz
);

create index if not exists chat_logs_created_at_idx on chat_logs (created_at desc);

-- เวลาที่ใช้แต่ละขั้น (มิลลิวินาที) เช่น {"router":1200,"docs":800,"db":150,"answer":9000,"total":11200}
-- ใช้ดูว่าคำตอบที่ช้าช้าที่ขั้นไหน (หน้า Admin → สถิติ → ตอบช้า)
alter table chat_logs add column if not exists timings jsonb;

-- เปิด RLS โดยไม่มี policy: anon อ่านหรือเขียนตารางตรง ๆ ไม่ได้
alter table chat_logs enable row level security;

-- รุ่นก่อนไม่มี p_timings: ลบก่อน ไม่ให้มีฟังก์ชันชื่อเดียวกันสองตัว (REST API จะเลือกไม่ได้ว่าใช้ตัวไหน)
drop function if exists log_chat(text, text, text, text[], boolean, int, text, int, boolean, text);

create or replace function log_chat(
  p_session_id text,
  p_question text,
  p_route text,
  p_backends text[],
  p_gate_pass boolean,
  p_evidence_count int,
  p_answer text,
  p_latency_ms int,
  p_cached boolean,
  p_error text,
  p_timings jsonb default null
)
returns uuid
language sql
security definer
set search_path = public
as $$
  insert into chat_logs (session_id, question, route, backends, gate_pass, evidence_count, answer, latency_ms, cached, error, timings)
  values (
    left(p_session_id, 64), left(p_question, 500), left(p_route, 20), p_backends,
    p_gate_pass, p_evidence_count, left(p_answer, 4000), p_latency_ms, coalesce(p_cached, false), left(p_error, 300),
    -- เก็บเฉพาะ object เล็ก ๆ (ใครมี anon key ก็เรียกฟังก์ชันนี้ได้)
    case when jsonb_typeof(p_timings) = 'object' and length(p_timings::text) <= 300 then p_timings end
  )
  returning id;
$$;

-- เปลี่ยนได้แค่ช่อง feedback ของแถวที่รู้ id (uuid สุ่ม เดาไม่ได้) ภายใน 1 วันหลังถาม
create or replace function set_feedback(p_log_id uuid, p_value smallint)
returns boolean
language sql
security definer
set search_path = public
as $$
  update chat_logs
     set feedback = case when p_value in (1, -1) then p_value else null end,
         feedback_at = now()
   where id = p_log_id
     and created_at > now() - interval '1 day'
  returning true;
$$;

revoke all on function log_chat(text, text, text, text[], boolean, int, text, int, boolean, text, jsonb) from public;
revoke all on function set_feedback(uuid, smallint) from public;
grant execute on function log_chat(text, text, text, text[], boolean, int, text, int, boolean, text, jsonb) to anon;
grant execute on function set_feedback(uuid, smallint) to anon;
revoke execute on function log_chat(text, text, text, text[], boolean, int, text, int, boolean, text, jsonb) from authenticated;
revoke execute on function set_feedback(uuid, smallint) from authenticated;

-- สรุปการใช้งานรายวัน (ดูใน SQL Editor: select * from chat_stats;)
create or replace view chat_stats with (security_invoker = true) as
select
  (created_at at time zone 'Asia/Bangkok')::date as day,
  count(*)                                                        as questions,
  count(distinct session_id)                                      as sessions,
  round(100.0 * count(*) filter (where gate_pass) / nullif(count(*), 0), 1) as answered_pct,
  count(*) filter (where route = 'abstain')                       as abstained,
  count(*) filter (where cached)                                  as from_cache,
  round(avg(latency_ms) filter (where not cached))                as avg_ms_uncached,
  count(*) filter (where feedback = 1)                            as thumbs_up,
  count(*) filter (where feedback = -1)                           as thumbs_down,
  count(*) filter (where error is not null)                       as errors
from chat_logs
group by 1
order by 1 desc;

revoke all on chat_stats from anon, authenticated;
