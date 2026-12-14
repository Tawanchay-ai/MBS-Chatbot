import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { BACKENDS, buildApiPath, planQuestion, searchTerms, evidenceGate } from '../api/_lib/plan.js';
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
  test('eq value is URL-encoded (Thai, spaces, &)', () => {
    const r = buildApiPath('program', { degree_level: 'ปริญญาตรี & x' });
    assert.ok(r.path.includes(`degree_level=eq.${encodeURIComponent('ปริญญาตรี & x')}`));
    assert.ok(!r.path.includes(' '));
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
    const e = buildApiPath('calendar', { academic_year: 'b'.repeat(100) });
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
  test('course listWhen: major_name + degree_level lists with short columns', () => {
    const q = qs(buildApiPath('course', { major_name: 'x', degree_level: 'ปริญญาตรี' }).path);
    assert.equal(q.select, BACKENDS.course.list);
    assert.equal(q.limit, '60');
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
  test('rows capped at 60 and non-array rows tolerated', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: i, a: 1 }));
    assert.equal(evidenceGate({ route: 'api', apiBackend: 'x', rows }).evidence.length, 60);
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
