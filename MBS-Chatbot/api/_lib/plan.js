// Routing plan, database query building and the Evidence Gate.

const ROUTES = new Set(['document', 'api', 'hybrid', 'chat', 'abstain']);
const CHAT_KINDS = new Set(['greet', 'thanks', 'bye', 'about']);
const MAX_API_ROWS = 25;

// backend → table, allowed filters (column: operator), ordering
export const BACKENDS = {
  calendar: { table: 'academic_calendar', filters: { academic_year: 'eq', semester: 'eq', event: 'ilike' }, order: 'start_date.asc' },
  program: { table: 'programs', filters: { major_name: 'ilike', major_code: 'eq' }, order: 'major_name.asc' },
  admission: { table: 'admissions', filters: { round_name: 'ilike', academic_year: 'eq' }, order: 'open_date.asc' },
  internship: { table: 'internships', filters: { type: 'ilike' }, order: 'type.asc' },
  advisor: { table: 'advisors', filters: { major_name: 'ilike', year_level: 'eq' }, order: 'year_level.asc' },
  contact: { table: 'contacts', filters: { unit: 'ilike' }, order: 'unit.asc' },
};

// Reads the Router's JSON safely. Bad JSON falls back to searching the handbook with the question.
export function planQuestion(planText, query) {
  let data = {};
  const text = String(planText || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try { data = JSON.parse(text.slice(start, end + 1)); } catch { data = {}; }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};

  let route = ROUTES.has(data.route) ? data.route : 'document';
  const apiBackend = Object.hasOwn(BACKENDS, data.api_backend) ? data.api_backend : 'none';
  if ((route === 'api' || route === 'hybrid') && apiBackend === 'none') route = 'document';

  const apiFilters = data.api_filters && typeof data.api_filters === 'object' && !Array.isArray(data.api_filters)
    ? data.api_filters : {};
  const docQuery = String(data.doc_query || query || '').trim().slice(0, 300);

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
// textFilters: false drops the "ilike" filters (used as a retry when wording doesn't match the data).
export function buildApiPath(apiBackend, apiFilters, { textFilters = true } = {}) {
  const spec = BACKENDS[apiBackend];
  if (!spec) return null;
  const parts = [];
  for (const [column, op] of Object.entries(spec.filters)) {
    if (!textFilters && op === 'ilike') continue;
    const raw = apiFilters?.[column];
    if (raw === undefined || raw === null || String(raw).trim() === '') continue;
    const value = String(raw).trim().slice(0, 60);
    if (op === 'eq') {
      parts.push(`${column}=eq.${encodeURIComponent(value)}`);
    } else {
      const cleaned = value.replace(/[*,()]/g, ' ').trim();
      parts.push(`${column}=ilike.*${encodeURIComponent(cleaned)}*`);
    }
  }
  // A specific filter needs only a few rows; "list everything" questions need the whole table
  // (the largest tables hold about 20 rows).
  const filtered = parts.length > 0;
  parts.push(`order=${spec.order}`, `limit=${filtered && textFilters ? 5 : MAX_API_ROWS}`);
  return { path: `${spec.table}?${parts.join('&')}`, table: spec.table };
}

// Decides whether there is enough evidence and prepares it for the LLM and the web page.
export function evidenceGate({ route, docs = [], rows = [], apiBackend = 'none', apiTable = '', minDocScore = 0.35 }) {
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

  for (const row of (Array.isArray(rows) ? rows : []).filter(r => r && typeof r === 'object').slice(0, MAX_API_ROWS)) {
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
