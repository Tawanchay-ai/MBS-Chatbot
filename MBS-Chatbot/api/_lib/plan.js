// Routing plan, database query building and the Evidence Gate.

const ROUTES = new Set(['document', 'api', 'hybrid', 'chat', 'abstain']);
const CHAT_KINDS = new Set(['greet', 'thanks', 'bye', 'about']);
const MAX_API_ROWS = 60;
// A backend with listLimit lists more rows than MAX_API_ROWS; this caps the evidence from any table.
const MAX_LIST_ROWS = 100;

// ---------- Rewriting the Router's filter values to the format stored in the tables ----------
// A value that cannot be read returns '' and the filter is dropped: a wrong value would match nothing,
// and text in a number column (e.g. semester "2/2569") makes the database return an error.
const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
const arabic = v => String(v).replace(/[๐-๙]/g, d => String(THAI_DIGITS.indexOf(d)));
const blank = v => v === undefined || v === null || String(v).trim() === '';

// The two lecturer roles in the advisors table. The Router may word them differently
// ("อาจารย์ที่ปรึกษา", "ประธานหลักสูตร"); wording that fits neither drops the filter instead of matching nothing.
function advisorRole(value) {
  if (/ที่ปรึกษา/.test(value)) return 'ที่ปรึกษา';
  if (/รับผิดชอบ|ประธาน|ประจำหลักสูตร/.test(value)) return 'ผู้รับผิดชอบหลักสูตร';
  return '';
}

// Academic years are stored in the Thai calendar ("2569"). Also reads "ปีการศึกษา 2569", 2026 and "69".
function thaiYear(value) {
  const m = arabic(value).match(/\d{4}|\d{2}/);
  if (!m) return '';
  let year = Number(m[0]);
  if (m[0].length === 2) year += 2500;
  else if (year < 2400) year += 543;
  return year >= 2500 && year <= 2700 ? String(year) : '';
}

// Semesters are stored as 1, 2 or 3 (summer). Also reads "ภาคเรียนที่ 2", "เทอม 1" and "ภาคฤดูร้อน".
function semesterNo(value) {
  const v = arabic(value);
  if (/ฤดูร้อน|summer/i.test(v)) return '3';
  if (/ภาคต้น/.test(v)) return '1';
  if (/ภาคปลาย/.test(v)) return '2';
  const m = v.match(/(?:^|\D)([1-3])(?!\d)/);
  return m ? m[1] : '';
}

// "2/2569" is semester 2 of academic year 2569, written in either field.
// A year the Router gave separately is kept.
function splitTerm(filters) {
  const m = arabic(`${filters.semester ?? ''} ${filters.academic_year ?? ''}`).match(/(?:^|\D)([1-3])\s*\/\s*(\d{4}|\d{2})(?!\d)/);
  if (!m) return filters;
  const year = blank(filters.academic_year) || String(filters.academic_year).includes('/') ? m[2] : filters.academic_year;
  return { ...filters, semester: m[1], academic_year: year };
}

// Students call general-education courses "จีอี" or "GE"; the handbook and course data say "ศึกษาทั่วไป".
// Used on the handbook search phrase and the course filters, in case the Router keeps the slang.
// จีอี, จี.อี., จี อี, เจนเอ็ด, เจ็นเอ็ด, GE, G.E., Ge, Gen Ed, general education (not "get", "German", "general")
const GE_SLANG = /จี\.?\s?อี\.?|เจ็?นเอ็ด|\bgen(?:eral)? ?ed(?:ucation)?\b|\bg\.?e\.?(?![a-z])/gi;
function generalEd(value) {
  return String(value).replace(GE_SLANG, ' ศึกษาทั่วไป ').replace(/\s+/g, ' ').trim();
}

// Degree levels are stored as ปริญญาตรี, ปริญญาโท and ปริญญาเอก. Also reads "ป.โท", "master", "PhD" ...
// "บัณฑิตศึกษา" (graduate studies) covers both master and doctoral degrees, so it drops the filter.
function degreeLevel(value) {
  const v = String(value).toLowerCase().replace(/\s+/g, '');
  if (/ปริญญาเอก|ป\.?เอก|^เอก$|ดุษฎี|doctor|ph\.?d/.test(v)) return 'ปริญญาเอก';
  if (/ปริญญาโท|ป\.?โท|^โท$|มหาบัณฑิต|master|mba/.test(v)) return 'ปริญญาโท';
  if (/บัณฑิตศึกษา|graduate/.test(v)) return '';
  if (/ปริญญาตรี|ป\.?ตรี|^ตรี$|บัณฑิต|bachelor|undergrad/.test(v)) return 'ปริญญาตรี';
  return '';
}

// Year of study (advisors), stored as a number: "ปี 1", "ชั้นปีที่ 2".
function yearLevel(value) {
  const m = arabic(value).match(/(?:^|\D)([1-8])(?!\d)/);
  return m ? m[1] : '';
}

const majorCode = value => String(value).toLowerCase().replace(/[^a-z0-9]/g, '');

// Course codes are stored as digits only ("0900102"). A value without digits is kept as it is:
// it matches nothing, so the question falls back to the handbook instead of listing every course.
function courseCode(value) {
  const digits = arabic(value).replace(/\D/g, '');
  return digits || value;
}

// backend → table, allowed filters, ordering.
// A filter is "eq", "ilike" (on the column of the same name) or { any: [columns] }: the value may appear in any of them.
// limit: rows for a filtered question (default 5). list: columns for an unfiltered "list everything" question,
// so long text columns don't flood the answer step. listLimit: rows for a list (default MAX_API_ROWS);
// listPlus: fn(filter values) → extra list columns (e.g. ",majors").
// When nothing matches, chat.js retries without the text filters (buildApiPath with textFilters: false):
//   looseRetry: false skips that retry, keepOnRetry lists text filters the retry still applies.
// prepare: fn(filters) runs first and may move values between filters (e.g. "2/2569").
// normalize: { filter: fn } rewrites the Router's value before use; an empty result drops the filter.
export const BACKENDS = {
  calendar: {
    table: 'academic_calendar',
    filters: { academic_year: 'eq', semester: 'eq', event: 'ilike' },
    order: 'start_date.asc',
    prepare: splitTerm,
    normalize: { academic_year: thaiYear, semester: semesterNo },
  },
  program: {
    table: 'programs',
    filters: { major_name: { any: ['major_name', 'aliases', 'curriculum_name'] }, major_code: 'eq', degree_level: 'eq' },
    order: 'degree_level.desc,major_name.asc',
    listWhen: ['degree_level'],
    list: 'id,degree_level,major_name,degree,study_period,tuition_per_semester,teaching_language',
    normalize: { major_code: majorCode, degree_level: degreeLevel },
  },
  course: {
    table: 'courses',
    filters: {
      course_code: 'ilike',
      course_name: { any: ['course_name_th', 'course_name_en'] },
      major_name: { any: ['majors'] },
      degree_level: 'eq',
      keyword: { any: ['course_name_th', 'course_name_en', 'description_th', 'description_en'] },
    },
    order: 'degree_level.desc,course_code.asc',
    limit: 8,
    // A course list (e.g. all courses of one major) only needs codes and names.
    listWhen: ['major_name', 'degree_level'],
    list: 'id,degree_level,course_code,course_name_th,course_name_en,credits',
    // All 77 general-education courses fit in one list, with "majors", which names each one's group
    // and whether it is required (faculty courses keep the short columns: their majors text is long).
    listLimit: MAX_LIST_ROWS,
    listPlus: values => (/ศึกษาทั่วไป/.test(values.major_name || '') ? ',majors' : ''),
    // 600+ courses: without the name or code the retry would only bring back unrelated courses.
    looseRetry: false,
    normalize: { course_code: courseCode, degree_level: degreeLevel, major_name: generalEd, course_name: generalEd, keyword: generalEd },
  },
  admission: {
    table: 'admissions',
    filters: { round_name: 'ilike', academic_year: 'eq' },
    order: 'open_date.asc',
    normalize: { academic_year: thaiYear },
  },
  tcas: {
    table: 'admission_schedule',
    filters: { round_name: 'ilike', quota: 'ilike', activity: 'ilike', academic_year: 'eq' },
    order: 'start_date.asc.nullslast',
    limit: MAX_API_ROWS,
    list: 'id,academic_year,round_name,quota,activity,start_date,end_date,note',
    normalize: { academic_year: thaiYear },
  },
  internship: { table: 'internships', filters: { type: 'ilike' }, order: 'type.asc' },
  // Lecturers: year advisors and, per programme, the lecturers responsible for it (role tells them apart).
  advisor: {
    table: 'advisors',
    filters: {
      role: 'ilike',
      major_name: { any: ['major_name', 'program_name_en'] },
      degree_level: 'eq',
      year_level: 'eq',
      advisor_name: 'ilike',
    },
    order: 'role.asc,degree_level.desc,id.asc',
    listWhen: ['role', 'degree_level'],
    list: 'id,role,degree_level,major_name,year_level,advisor_name,room,email',
    // The whole lecturer list is small, so a question gets every matching row (up to the global cap)
    // instead of a fixed few that could cut off advisors or responsible lecturers.
    limit: MAX_API_ROWS,
    // Without the role, a retry would answer an advisor question with the responsible lecturers.
    keepOnRetry: ['role'],
    normalize: { role: advisorRole, degree_level: degreeLevel, year_level: yearLevel },
  },
  contact: { table: 'contacts', filters: { unit: 'ilike' }, order: 'unit.asc' },
};

// Reads the Router's JSON safely. Bad JSON falls back to searching the handbook with the question.
export function planQuestion(planText, query) {
  let data = null;
  const text = String(planText || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try { data = JSON.parse(text.slice(start, end + 1)); } catch { data = null; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = null;
  // No readable plan: the handbook search below is a stand-in, so chat.js does not cache it.
  const fallback = !data || !ROUTES.has(data.route);
  data ||= {};

  let route = ROUTES.has(data.route) ? data.route : 'document';
  const apiBackend = Object.hasOwn(BACKENDS, data.api_backend) ? data.api_backend : 'none';
  if ((route === 'api' || route === 'hybrid') && apiBackend === 'none') route = 'document';

  const apiFilters = data.api_filters && typeof data.api_filters === 'object' && !Array.isArray(data.api_filters)
    ? data.api_filters : {};
  const docQuery = generalEd(data.doc_query || query || '').slice(0, 300);

  return {
    route,
    needDoc: route === 'document' || route === 'hybrid',
    needApi: route === 'api' || route === 'hybrid',
    apiBackend,
    apiFilters,
    docQuery,
    // Several conditions at once, or a comparison/recommendation: the answer step thinks first.
    reasoning: data.reasoning === true,
    // route "chat": which fixed reply to send (greeting when the Router gave none)
    chatKind: CHAT_KINDS.has(data.chat_kind) ? data.chat_kind : 'greet',
    fallback,
  };
}

// Keywords for the handbook's keyword score: split the search phrase on spaces.
export function searchTerms(docQuery) {
  return [...new Set(String(docQuery || '')
    .replace(/[%_\\]/g, ' ')
    .split(/\s+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2))].slice(0, 8);
}

// Builds a PostgREST path. Only whitelisted tables and columns can appear.
// textFilters: false drops the text filters (used as a retry when wording doesn't match the data);
// it returns null for a backend with looseRetry: false.
export function buildApiPath(apiBackend, apiFilters, { textFilters = true } = {}) {
  const spec = BACKENDS[apiBackend];
  if (!spec) return null;
  if (!textFilters && spec.looseRetry === false) return null;
  const parts = [];
  const anyGroups = [];
  const used = [];
  const values = {};   // each filter's value after normalize, for listPlus
  const given = apiFilters && typeof apiFilters === 'object' ? apiFilters : {};
  const filters = spec.prepare ? spec.prepare(given) : given;
  for (const [key, op] of Object.entries(spec.filters)) {
    if (!textFilters && op !== 'eq' && !spec.keepOnRetry?.includes(key)) continue;
    const raw = filters[key];
    if (blank(raw)) continue;
    let value = String(raw).trim().slice(0, 60);
    if (spec.normalize?.[key]) value = spec.normalize[key](value);
    if (!value) continue;
    used.push(key);
    values[key] = value;
    if (op === 'eq') {
      parts.push(`${key}=eq.${encodeURIComponent(value)}`);
      continue;
    }
    let cleaned = value.replace(/[*,()"\\]/g, ' ').replace(/\s+/g, ' ').trim();
    if (key === 'course_code') cleaned = cleaned.replace(/\s+/g, '');   // "0900 102" is stored as "0900102"
    if (!cleaned) continue;
    if (op === 'ilike') {
      parts.push(`${key}=ilike.*${encodeURIComponent(cleaned)}*`);
    } else {
      anyGroups.push(`or(${op.any.map(c => `${c}.ilike.*${encodeURIComponent(cleaned)}*`).join(',')})`);
    }
  }
  if (anyGroups.length) parts.push(`and=(${anyGroups.join(',')})`);

  // A specific filter needs only a few rows; "list everything" questions need the whole table
  // (or, for big tables, its first rows) with the short columns only.
  const filtered = used.length > 0;
  const listing = !filtered || (spec.listWhen && used.every(k => spec.listWhen.includes(k)));
  if (listing && spec.list) parts.unshift(`select=${spec.list}${spec.listPlus?.(values) || ''}`);
  const limit = filtered && textFilters && !listing ? (spec.limit || 5) : (listing && spec.listLimit) || MAX_API_ROWS;
  parts.push(`order=${spec.order}`, `limit=${limit}`);
  return { path: `${spec.table}?${parts.join('&')}`, table: spec.table, limit, listing };
}

// Decides whether there is enough evidence and prepares it for the LLM and the web page.
// truncated: the table query hit its row limit, so there may be more rows than the evidence shows.
export function evidenceGate({ route, docs = [], rows = [], apiBackend = 'none', apiTable = '', minDocScore = 0.35, truncated = false }) {
  const evidence = [];
  const lines = [];

  for (const chunk of (docs || []).slice(0, 6)) {
    const score = Number(chunk?.score);
    if (!chunk?.content || (Number.isFinite(score) && score < minDocScore)) continue;
    const ref = `E${evidence.length + 1}`;
    const title = chunk.heading || chunk.source || 'คู่มือการเรียน';
    evidence.push({
      kind: 'doc',
      ref,
      id: `DOC-${chunk.id ?? ref}`,
      title,
      snip: String(chunk.content).slice(0, 300),
      meta: `${chunk.source || 'คู่มือการเรียน'}${Number.isFinite(score) ? ` · คะแนน ${score.toFixed(2)}` : ''}`,
    });
    lines.push(`[${ref}] (เอกสาร: ${title})\n${chunk.content}`);
  }

  for (const row of (Array.isArray(rows) ? rows : []).filter(r => r && typeof r === 'object').slice(0, MAX_LIST_ROWS)) {
    const ref = `E${evidence.length + 1}`;
    const shown = Object.fromEntries(Object.entries(row).filter(([k, v]) => k !== 'id' && v !== null && v !== ''));
    const json = JSON.stringify(shown, null, 2);
    evidence.push({
      kind: 'api',
      ref,
      id: `API-${apiBackend}-${row.id ?? ''}`,
      title: `ฐานข้อมูล · ${apiBackend}`,
      json,
      meta: `ตาราง ${apiTable}`,
    });
    lines.push(`[${ref}] (ฐานข้อมูล ${apiTable})\n${json}`);
  }

  const hasDoc = evidence.some(e => e.kind === 'doc');
  const hasApi = evidence.some(e => e.kind === 'api');
  if (hasApi && truncated) {
    const shown = evidence.filter(e => e.kind === 'api').length;
    lines.push(`(หมายเหตุ: ตาราง ${apiTable} มีข้อมูลมากกว่านี้ หลักฐานข้างบนแสดง ${shown} แถวแรกเท่านั้น รายการจึงไม่ครบ บอกผู้ใช้ว่าแสดงเพียงบางส่วน และให้ถามให้เจาะจงขึ้น)`);
  }
  const pass = hasDoc || hasApi;
  const finalRoute = !pass ? 'abstain' : hasDoc && hasApi ? 'hybrid' : hasDoc ? 'document' : 'api';

  let text;
  if (!pass) text = 'ไม่พบข้อมูลที่เกี่ยวข้อง';
  else if (route === 'hybrid' && !(hasDoc && hasApi)) text = 'พบข้อมูลจากแหล่งเดียว อาจตอบได้ไม่ครบ';
  else text = `พบ ${evidence.length} รายการ`;

  return {
    pass,
    route: finalRoute,
    backends: [...(hasDoc ? ['document'] : []), ...(hasApi ? [apiBackend] : [])],
    evidence,
    gate: { pass, text },
    evidenceText: lines.join('\n\n'),
  };
}
