import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BACKENDS, buildApiPath, planQuestion, searchTerms, evidenceGate } from '../api/_lib/plan.js';
import { ROUTER_SYSTEM, answerSystem } from '../api/_lib/prompts.js';
import { TABLES } from '../api/_lib/admin-tables.js';

const qs = path => Object.fromEntries(path.split('?')[1].split('&').map(p => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));

describe('BACKENDS config', () => {
  test('every backend points at a table the admin page also knows', () => {
    for (const [name, spec] of Object.entries(BACKENDS)) {
      assert.ok(Object.hasOwn(TABLES, spec.table), `${name} -> ${spec.table}`);
    }
  });
  test('filter ops are eq, ilike or {any:[...]}', () => {
    for (const spec of Object.values(BACKENDS)) {
      for (const op of Object.values(spec.filters)) {
        assert.ok(op === 'eq' || op === 'ilike' || (Array.isArray(op.any) && op.any.length > 0));
      }
    }
  });
  test('filtered columns exist in admin table spec', () => {
    for (const [name, spec] of Object.entries(BACKENDS)) {
      const cols = new Set(TABLES[spec.table].columns.map(c => c.name));
      for (const [key, op] of Object.entries(spec.filters)) {
        const targets = typeof op === 'string' ? [key] : op.any;
        for (const c of targets) assert.ok(cols.has(c), `${name}.${key} -> ${c}`);
      }
    }
  });
});

describe('buildApiPath', () => {
  test('unknown backend returns null', () => {
    assert.equal(buildApiPath('nope', {}), null);
    assert.equal(buildApiPath('none', {}), null);
  });
  test('eq filter is encoded', () => {
    const r = buildApiPath('calendar', { academic_year: '2569', semester: '1' });
    assert.equal(r.table, 'academic_calendar');
    assert.match(r.path, /^academic_calendar\?/);
    assert.match(r.path, /academic_year=eq\.2569/);
    assert.match(r.path, /semester=eq\.1/);
    assert.match(r.path, /order=start_date\.asc/);
  });
  test('eq value is URL-encoded (Thai); normalising leaves no raw space or & in it', () => {
    const r = buildApiPath('program', { degree_level: 'ปริญญาตรี & x' });
    assert.ok(r.path.includes(`degree_level=eq.${encodeURIComponent('ปริญญาตรี')}&`));
    assert.ok(!r.path.includes(' '));
    assert.equal(r.path.split('&').filter(p => p.startsWith('degree_level=')).length, 1);
  });
  test('ilike filter wraps in wildcards', () => {
    const r = buildApiPath('calendar', { event: 'สอบ' });
    assert.ok(r.path.includes(`event=ilike.*${encodeURIComponent('สอบ')}*`));
  });
  test('unknown filter keys are ignored (whitelist)', () => {
    const r = buildApiPath('calendar', { evil: 'x', 'id=eq.1&select': 'y' });
    assert.ok(!r.path.includes('evil'));
    assert.ok(!r.path.includes('select=*'));
    assert.ok(!/id=eq/.test(r.path));
  });
  test('stripping of * , ( ) " \\ characters in ilike values', () => {
    const r = buildApiPath('calendar', { event: 'a*b,c(d)e"f\\g' });
    const v = qs(r.path).event;
    assert.equal(decodeURIComponent(v), 'ilike.*a b c d e f g*');
    for (const ch of [',', '(', ')', '"', '\\']) assert.ok(!v.includes(ch));
  });
  test('value of only special chars drops the filter', () => {
    const r = buildApiPath('calendar', { event: '*,()"\\' });
    assert.ok(!r.path.includes('event='));
  });
  test('empty, null, undefined, whitespace values ignored', () => {
    const r = buildApiPath('calendar', { event: '', semester: null, academic_year: undefined });
    assert.ok(!/event=|semester=|academic_year=/.test(r.path));
    const r2 = buildApiPath('calendar', { event: '   ' });
    assert.ok(!r2.path.includes('event='));
  });
  test('numeric values are accepted', () => {
    assert.match(buildApiPath('calendar', { semester: 2 }).path, /semester=eq\.2/);
  });
  test('value capped at 60 characters', () => {
    const r = buildApiPath('calendar', { event: 'a'.repeat(100) });
    assert.ok(r.path.includes(`ilike.*${'a'.repeat(60)}*`));
    assert.ok(!r.path.includes('a'.repeat(61)));
    const e = buildApiPath('program', { major_code: 'b'.repeat(100) });
    assert.ok(e.path.includes(`eq.${'b'.repeat(60)}&`) || e.path.includes(`eq.${'b'.repeat(60)}`));
    assert.ok(!e.path.includes('b'.repeat(61)));
  });
  test('{any} filter builds and(or(...)) over all columns', () => {
    const r = buildApiPath('program', { major_name: 'บัญชี' });
    const enc = encodeURIComponent('บัญชี');
    assert.ok(r.path.includes(
      `and=(or(major_name.ilike.*${enc}*,aliases.ilike.*${enc}*,curriculum_name.ilike.*${enc}*))`));
  });
  test('multiple {any} groups are joined by comma inside and=()', () => {
    const r = buildApiPath('course', { course_name: 'x', keyword: 'y' });
    assert.match(r.path, /and=\(or\([^)]*\),or\([^)]*\)\)/);
  });
  test('course_code spaces are removed', () => {
    const r = buildApiPath('course', { course_code: '0900 102' });
    assert.ok(r.path.includes('course_code=ilike.*0900102*'));
  });
  test('other ilike values keep single spaces (collapsed)', () => {
    const r = buildApiPath('calendar', { event: 'a    b' });
    assert.ok(r.path.includes(`ilike.*${encodeURIComponent('a b')}*`));
  });
  test('no filters: list select, max rows', () => {
    const r = buildApiPath('program', {});
    const q = qs(r.path);
    assert.equal(q.select, BACKENDS.program.list);
    assert.equal(q.limit, '60');
    assert.equal(q.order, BACKENDS.program.order);
    assert.ok(r.path.startsWith('programs?select='));
  });
  test('no filters and no list: no select', () => {
    const r = buildApiPath('calendar', {});
    assert.ok(!r.path.includes('select='));
    assert.equal(qs(r.path).limit, '60');
  });
  test('listWhen filters only: still listing', () => {
    const r = buildApiPath('program', { degree_level: 'ปริญญาตรี' });
    const q = qs(r.path);
    assert.equal(q.select, BACKENDS.program.list);
    assert.equal(q.limit, '60');
  });
  test('filter outside listWhen: no list select, default limit 5', () => {
    const r = buildApiPath('program', { major_name: 'x' });
    const q = qs(r.path);
    assert.equal(q.select, undefined);
    assert.equal(q.limit, '5');
  });
  test('course specific filter uses backend limit 8', () => {
    assert.equal(qs(buildApiPath('course', { course_code: '0900102' }).path).limit, '8');
  });
  test('course listWhen: major_name + degree_level lists with short columns, up to 100 courses', () => {
    const r = buildApiPath('course', { major_name: 'x', degree_level: 'ปริญญาตรี' });
    const q = qs(r.path);
    assert.equal(q.select, BACKENDS.course.list);
    assert.equal(q.limit, '100');
    assert.equal(r.limit, 100);
    assert.equal(r.listing, true);
  });
  test('all 77 general-education (GE) courses fit, with the column that names their group', () => {
    for (const name of ['ศึกษาทั่วไป', 'GE', 'จีอี', 'วิชาศึกษาทั่วไป']) {
      const q = qs(buildApiPath('course', { major_name: name }).path);
      assert.equal(q.limit, '100', name);
      assert.equal(q.select, `${BACKENDS.course.list},majors`, name);
    }
  });
  test('a faculty major list does not carry the long majors column', () => {
    assert.equal(qs(buildApiPath('course', { major_name: 'การบัญชี' }).path).select, BACKENDS.course.list);
  });
  test('a specific course question is not a listing', () => {
    const r = buildApiPath('course', { course_code: '0043001' });
    assert.equal(r.listing, false);
    assert.equal(r.limit, 8);
  });
  test('tcas always limit 60 even when filtered', () => {
    const q = qs(buildApiPath('tcas', { round_name: 'รอบ 1' }).path);
    assert.equal(q.limit, '60');
    assert.equal(q.select, undefined);
  });
  test('textFilters:false drops ilike/any filters but keeps eq', () => {
    const r = buildApiPath('program', { major_name: 'm', major_code: 'bc', degree_level: 'ปริญญาตรี' }, { textFilters: false });
    assert.ok(!/ilike|and=/.test(r.path));
    assert.match(r.path, /major_code=eq\.bc/);
    assert.match(r.path, /degree_level=eq\./);
  });
  test('textFilters:false on courses gives no retry path: it would only list unrelated courses', () => {
    assert.equal(buildApiPath('course', { course_name: 'x', degree_level: 'ปริญญาตรี' }, { textFilters: false }), null);
    assert.ok(buildApiPath('course', { course_name: 'x' }));
  });
  test('textFilters:false uses limit 60 and list select when only eq remain', () => {
    const q = qs(buildApiPath('program', { major_name: 'x', degree_level: 'ปริญญาตรี' }, { textFilters: false }).path);
    assert.equal(q.limit, '60');
    assert.equal(q.select, BACKENDS.program.list);
  });
  test('textFilters:false with eq outside listWhen: limit 60', () => {
    const q = qs(buildApiPath('calendar', { academic_year: '2569', event: 'x' }, { textFilters: false }).path);
    assert.equal(q.limit, '60');
  });
  test('null/undefined apiFilters are tolerated', () => {
    assert.ok(buildApiPath('contact', null));
    assert.ok(buildApiPath('contact', undefined));
  });
  test('path contains only safe characters for injection attempts', () => {
    const r = buildApiPath('internship', { type: 'x&select=*&limit=1000#' });
    const q = r.path.split('?')[1].split('&');
    assert.equal(q.filter(p => p.startsWith('limit=')).length, 1);
    assert.equal(q.filter(p => p.startsWith('select=')).length, 0);
  });
});

describe('planQuestion', () => {
  test('parses JSON embedded in prose', () => {
    const p = planQuestion('here: {"route":"api","api_backend":"calendar","api_filters":{"semester":1}} done', 'q');
    assert.equal(p.route, 'api');
    assert.equal(p.needApi, true);
    assert.equal(p.needDoc, false);
    assert.equal(p.apiBackend, 'calendar');
    assert.deepEqual(p.apiFilters, { semester: 1 });
  });
  test('bad JSON falls back to document with the question', () => {
    const p = planQuestion('garbage {', 'ค่าเทอม');
    assert.equal(p.route, 'document');
    assert.equal(p.needDoc, true);
    assert.equal(p.docQuery, 'ค่าเทอม');
    assert.equal(p.chatKind, 'greet');
    assert.equal(p.reasoning, false);
  });
  test('empty/null input', () => {
    assert.equal(planQuestion(null, 'x').route, 'document');
    assert.equal(planQuestion(undefined, undefined).docQuery, '');
  });
  test('api route without valid backend becomes document', () => {
    assert.equal(planQuestion('{"route":"api","api_backend":"bogus"}', 'q').route, 'document');
    assert.equal(planQuestion('{"route":"hybrid"}', 'q').route, 'document');
  });
  test('prototype names are not valid backends', () => {
    assert.equal(planQuestion('{"route":"api","api_backend":"toString"}', 'q').apiBackend, 'none');
  });
  test('hybrid needs both', () => {
    const p = planQuestion('{"route":"hybrid","api_backend":"contact"}', 'q');
    assert.ok(p.needDoc && p.needApi);
  });
  test('unknown route -> document', () => {
    assert.equal(planQuestion('{"route":"zzz"}', 'q').route, 'document');
  });
  test('chat kind validation and reasoning flag', () => {
    assert.equal(planQuestion('{"route":"chat","chat_kind":"thanks"}', 'q').chatKind, 'thanks');
    assert.equal(planQuestion('{"route":"chat","chat_kind":"x"}', 'q').chatKind, 'greet');
    assert.equal(planQuestion('{"reasoning":true}', 'q').reasoning, true);
    assert.equal(planQuestion('{"reasoning":"true"}', 'q').reasoning, false);
  });
  test('api_filters must be a plain object', () => {
    assert.deepEqual(planQuestion('{"api_filters":[1]}', 'q').apiFilters, {});
    assert.deepEqual(planQuestion('{"api_filters":"x"}', 'q').apiFilters, {});
  });
  test('doc_query trimmed and capped at 300', () => {
    assert.equal(planQuestion(`{"doc_query":"${'a'.repeat(400)}"}`, 'q').docQuery.length, 300);
    assert.equal(planQuestion('{"doc_query":"  hi  "}', 'q').docQuery, 'hi');
  });
  test('JSON array at top level ignored', () => {
    assert.equal(planQuestion('[1,2]', 'q').route, 'document');
  });
  test('a readable plan is not a fallback; unreadable output or a missing/unknown route is', () => {
    // chat.js keeps only real plans in its cache, so a one-off bad Router reply is not reused for 10 minutes.
    assert.equal(planQuestion('{"route":"document","doc_query":"x"}', 'q').fallback, false);
    assert.equal(planQuestion('{"route":"api","api_backend":"calendar"}', 'q').fallback, false);
    for (const bad of ['garbage {', '', null, '[1,2]', '{"route":"zzz"}', '{"doc_query":"x"}']) {
      assert.equal(planQuestion(bad, 'q').fallback, true, String(bad));
    }
  });
});

describe('GE slang in the handbook search phrase', () => {
  test('the Router is told that จีอี / GE means วิชาศึกษาทั่วไป', () => {
    assert.match(ROUTER_SYSTEM, /จีอี/);
    assert.match(ROUTER_SYSTEM, /"จีอี"[^\n]*ศึกษาทั่วไป/);
  });

  test('a search phrase the Router left as "จีอี" or "GE" is searched as ศึกษาทั่วไป', () => {
    const plan = planQuestion('{"route":"document","api_backend":"none","api_filters":{},"doc_query":"สอบจีอีชนกัน ติดต่อ"}');
    assert.equal(plan.docQuery, 'สอบ ศึกษาทั่วไป ชนกัน ติดต่อ');
    assert.ok(searchTerms(plan.docQuery).includes('ศึกษาทั่วไป'));
    // also when the Router's reply could not be read and the question itself is searched
    assert.equal(planQuestion('???', 'วิชา GE ลงยังไง').docQuery, 'วิชา ศึกษาทั่วไป ลงยังไง');
  });

  test('other ways of writing GE are read as ศึกษาทั่วไป too', () => {
    for (const q of ['วิชาGEมีอะไร', 'วิชา Ge มีอะไร', 'วิชา G.E. มีอะไร', 'วิชา จี.อี. มีอะไร', 'วิชา จี อี มีอะไร',
      'วิชา general education มีอะไร', 'วิชา Gen Ed มีอะไร', 'วิชาเจ็นเอ็ดมีอะไร', 'วิชาเจนเอ็ดมีอะไร']) {
      assert.match(planQuestion('???', q).docQuery, /^วิชา ?ศึกษาทั่วไป ?มีอะไร$/, q);
    }
    // words that only contain the letters are left alone
    assert.equal(planQuestion('???', 'German get general').docQuery, 'German get general');
  });

  test('the answering AI is told that GE means ศึกษาทั่วไป, so evidence about ศึกษาทั่วไป answers a GE question', () => {
    assert.match(answerSystem('x'), /GE[^\n]*ศึกษาทั่วไป/);
  });
});

describe('searchTerms', () => {
  test('splits, dedupes, drops short terms, caps at 8', () => {
    assert.deepEqual(searchTerms('a bb bb ccc'), ['bb', 'ccc']);
    assert.equal(searchTerms('t1 t2 t3 t4 t5 t6 t7 t8 t9 t10').length, 8);
  });
  test('replaces % _ \\ with spaces', () => {
    assert.deepEqual(searchTerms('ab%cd_ef\\gh'), ['ab', 'cd', 'ef', 'gh']);
  });
  test('empty input', () => {
    assert.deepEqual(searchTerms(''), []);
    assert.deepEqual(searchTerms(null), []);
  });
});

describe('evidenceGate: long lists', () => {
  const rows = n => Array.from({ length: n }, (_, i) => ({ id: i + 1, course_code: `00${41000 + i}`, course_name_th: `วิชา ${i + 1}` }));
  test('up to 100 table rows are all kept as evidence', () => {
    const g = evidenceGate({ route: 'api', rows: rows(77), apiBackend: 'course', apiTable: 'courses' });
    assert.equal(g.evidence.length, 77);
    assert.ok(!g.evidenceText.includes('ไม่ครบ'));
  });
  test('a list cut at its limit says so, so the answer does not claim it is complete', () => {
    const g = evidenceGate({ route: 'api', rows: rows(100), apiBackend: 'course', apiTable: 'courses', truncated: true });
    assert.equal(g.evidence.length, 100);
    assert.match(g.evidenceText, /แสดง 100 แถวแรก/);
    assert.match(g.evidenceText, /ไม่ครบ/);
  });
});

describe('evidenceGate', () => {
  test('no evidence abstains', () => {
    const g = evidenceGate({ route: 'document' });
    assert.equal(g.pass, false);
    assert.equal(g.route, 'abstain');
    assert.deepEqual(g.backends, []);
    assert.equal(g.evidenceText, '');
  });
  test('low-score docs filtered, high-score kept', () => {
    const g = evidenceGate({ route: 'document', docs: [
      { id: 1, content: 'low', score: 0.1 }, { id: 2, content: 'good', score: 0.9, heading: 'H', source: 's' },
    ] });
    assert.equal(g.evidence.length, 1);
    assert.equal(g.evidence[0].id, 'DOC-2');
    assert.equal(g.evidence[0].title, 'H');
    assert.match(g.evidence[0].meta, /0\.90/);
    assert.equal(g.route, 'document');
    assert.equal(g.gate.text, 'พบ 1 รายการ');
  });
  test('docs without score pass; empty content dropped; max 6 docs', () => {
    const docs = Array.from({ length: 10 }, (_, i) => ({ id: i, content: `c${i}` }));
    assert.equal(evidenceGate({ route: 'document', docs }).evidence.length, 6);
    // the cap is applied before filtering, so an empty chunk in the first 6 uses up a slot
    docs.unshift({ id: 'x', content: '' });
    assert.equal(evidenceGate({ route: 'document', docs }).evidence.length, 5);
  });
  test('api rows: id and null/empty fields hidden, refs continue numbering', () => {
    const g = evidenceGate({
      route: 'hybrid', apiBackend: 'contact', apiTable: 'contacts',
      docs: [{ id: 1, content: 'd', score: 1 }],
      rows: [{ id: 5, unit: 'u', phone: null, email: '' }, null, 'x'],
    });
    assert.equal(g.route, 'hybrid');
    assert.deepEqual(g.backends, ['document', 'contact']);
    assert.equal(g.evidence[1].ref, 'E2');
    assert.equal(g.evidence[1].id, 'API-contact-5');
    assert.deepEqual(JSON.parse(g.evidence[1].json), { unit: 'u' });
    assert.equal(g.gate.text, 'พบ 2 รายการ');
  });
  test('hybrid route with only one source warns', () => {
    const g = evidenceGate({ route: 'hybrid', apiBackend: 'contact', apiTable: 'contacts', rows: [{ id: 1, unit: 'u' }] });
    assert.equal(g.route, 'api');
    assert.equal(g.gate.text, 'พบข้อมูลจากแหล่งเดียว อาจตอบได้ไม่ครบ');
  });
  test('rows capped at 100 (the longest list) and non-array rows tolerated', () => {
    const rows = Array.from({ length: 150 }, (_, i) => ({ id: i, a: 1 }));
    assert.equal(evidenceGate({ route: 'api', apiBackend: 'x', rows }).evidence.length, 100);
    assert.equal(evidenceGate({ route: 'api', rows: 'nope' }).pass, false);
  });
});

describe('advisor backend (lecturers)', () => {
  test('listing by role keeps room and email, so contact questions can be answered', () => {
    const { path } = buildApiPath('advisor', { role: 'ที่ปรึกษา' });
    assert.match(path, /select=[^&]*\broom\b/);
    assert.match(path, /select=[^&]*\bemail\b/);
  });
  test('a programme question gets every matching row up to the global cap (60), not a fixed few', () => {
    const { path } = buildApiPath('advisor', { major_name: 'การตลาด' });
    assert.match(path, /limit=60$/);
    assert.match(path, /or\(major_name\.ilike\.\*.+\*,program_name_en\.ilike\.\*.+\*\)/);
  });
  test('the retry without text filters keeps the role and drops the programme', () => {
    const loose = decodeURIComponent(buildApiPath('advisor', { role: 'ที่ปรึกษา', major_name: 'การตลาด' }, { textFilters: false }).path);
    assert.match(loose, /role=ilike\.\*ที่ปรึกษา\*/);
    assert.doesNotMatch(loose, /major_name\.ilike|program_name_en/);
  });
  test('role wording is normalised to the two stored roles; other wording drops the filter', () => {
    const role = r => decodeURIComponent(buildApiPath('advisor', { role: r }).path).match(/role=ilike\.\*([^*]*)\*/)?.[1] ?? null;
    assert.equal(role('อาจารย์ที่ปรึกษา'), 'ที่ปรึกษา');
    assert.equal(role('ผู้รับผิดชอบหลักสูตร'), 'ผู้รับผิดชอบหลักสูตร');
    assert.equal(role('ประธานหลักสูตร'), 'ผู้รับผิดชอบหลักสูตร');
    assert.equal(role('อาจารย์'), null);
  });
});

describe('filter values are rewritten to the stored format', () => {
  const filters = (backend, f) => Object.fromEntries(
    buildApiPath(backend, f).path.split('?')[1].split('&')
      .map(p => [p.slice(0, p.indexOf('=')), decodeURIComponent(p.slice(p.indexOf('=') + 1))])
      .filter(([k]) => !['select', 'order', 'limit'].includes(k)));

  test('semester "2/2569" becomes semester 2 of academic year 2569', () => {
    assert.deepEqual(filters('calendar', { semester: '2/2569' }), { academic_year: 'eq.2569', semester: 'eq.2' });
    assert.deepEqual(filters('calendar', { semester: 'ภาคเรียนที่ 1/69' }), { academic_year: 'eq.2569', semester: 'eq.1' });
    // a year the Router gave on its own is kept
    assert.deepEqual(filters('calendar', { semester: '2/2569', academic_year: '2568' }), { academic_year: 'eq.2568', semester: 'eq.2' });
    // the same pattern in the year field
    assert.deepEqual(filters('calendar', { academic_year: '2/2569' }), { academic_year: 'eq.2569', semester: 'eq.2' });
  });

  test('semester wording becomes 1, 2 or 3; anything else drops the filter instead of a database error', () => {
    const sem = v => filters('calendar', { semester: v }).semester ?? null;
    assert.equal(sem('ภาคเรียนที่ 2'), 'eq.2');
    assert.equal(sem('เทอม 1'), 'eq.1');
    assert.equal(sem(3), 'eq.3');
    assert.equal(sem('ภาคฤดูร้อน'), 'eq.3');
    assert.equal(sem('ภาคต้น'), 'eq.1');
    assert.equal(sem('ภาคปลาย'), 'eq.2');
    assert.equal(sem('๒'), 'eq.2');
    for (const bad of ['เทอมนี้', '5', '2569', 'abc']) assert.equal(sem(bad), null, bad);
  });

  test('academic years are Thai (พ.ศ.): CE years and two-digit years are converted', () => {
    const year = (backend, v) => filters(backend, { academic_year: v }).academic_year ?? null;
    assert.equal(year('calendar', '2569'), 'eq.2569');
    assert.equal(year('calendar', 'ปีการศึกษา 2569'), 'eq.2569');
    assert.equal(year('calendar', 2026), 'eq.2569');
    assert.equal(year('tcas', 'ปี 70'), 'eq.2570');
    assert.equal(year('admission', '๒๕๗๐'), 'eq.2570');
    for (const bad of ['ปีนี้', '12345', '1']) assert.equal(year('calendar', bad), null, bad);
  });

  test('degree level wording becomes ปริญญาตรี, ปริญญาโท or ปริญญาเอก', () => {
    const level = (backend, v) => filters(backend, { degree_level: v }).degree_level ?? null;
    for (const v of ['ป.โท', 'ปโท', 'โท', 'ปริญญาโท', 'Master', 'MBA', 'มหาบัณฑิต']) assert.equal(level('program', v), 'eq.ปริญญาโท', v);
    for (const v of ['ป.เอก', 'เอก', 'ปริญญาเอก', 'PhD', 'Ph.D.', 'ดุษฎีบัณฑิต']) assert.equal(level('program', v), 'eq.ปริญญาเอก', v);
    for (const v of ['ป.ตรี', 'ตรี', 'ปริญญาตรี', 'bachelor']) assert.equal(level('course', v), 'eq.ปริญญาตรี', v);
    assert.equal(level('advisor', 'ป. โท'), 'eq.ปริญญาโท');
    // "graduate" covers both master and doctoral degrees: no filter rather than a wrong one
    for (const v of ['บัณฑิตศึกษา', 'graduate', 'อะไรก็ได้']) assert.equal(level('program', v), null, v);
  });

  test('year level keeps only the year number', () => {
    const yl = v => filters('advisor', { year_level: v }).year_level ?? null;
    assert.equal(yl('ปี 1'), 'eq.1');
    assert.equal(yl('ชั้นปีที่ 2'), 'eq.2');
    assert.equal(yl(4), 'eq.4');
    assert.equal(yl('ปีสุดท้าย'), null);
  });

  test('course filters read GE slang ("จีอี", "GE") as ศึกษาทั่วไป, the word the course data uses', () => {
    const url = decodeURIComponent(buildApiPath('course', { major_name: 'จีอี' }).path);
    assert.match(url, /majors\.ilike\.\*ศึกษาทั่วไป\*/);
    assert.match(decodeURIComponent(buildApiPath('course', { keyword: 'วิชา GE' }).path), /\.ilike\.\*วิชา ศึกษาทั่วไป\*/);
    // words that only contain the letters g-e are not GE
    assert.match(decodeURIComponent(buildApiPath('course', { keyword: 'change' }).path), /\.ilike\.\*change\*/);
  });

  test('programme codes are lower case; course codes keep digits only', () => {
    assert.equal(filters('program', { major_code: ' BC ' }).major_code, 'eq.bc');
    assert.equal(filters('course', { course_code: 'รหัส 0900-102' }).course_code, 'ilike.*0900102*');
    assert.equal(filters('course', { course_code: '๐๙๐๐๑๐๒' }).course_code, 'ilike.*0900102*');
    // a value with no digits at all is kept, so it still matches nothing instead of listing every course
    assert.equal(filters('course', { course_code: 'บัญชี' }).course_code, 'ilike.*บัญชี*');
  });
});

