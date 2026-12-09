import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { TABLES, cleanRow, cleanSlug, InputError } from '../api/_lib/admin-tables.js';

const TYPES = new Set(['text', 'longtext', 'int', 'number', 'date', 'url', 'email']);

describe('TABLES specs', () => {
  test('expected tables exist', () => {
    assert.deepEqual(Object.keys(TABLES).sort(), [
      'academic_calendar', 'admission_schedule', 'admissions', 'advisors', 'contacts', 'courses', 'internships', 'programs',
    ]);
  });
  for (const [name, spec] of Object.entries(TABLES)) {
    test(`${name}: label, order, columns valid`, () => {
      assert.ok(spec.label);
      assert.ok(spec.order);
      assert.ok(spec.columns.length > 0);
      const names = spec.columns.map(c => c.name);
      assert.equal(new Set(names).size, names.length, 'unique column names');
      for (const c of spec.columns) {
        assert.match(c.name, /^[a-z][a-z0-9_]*$/);
        assert.ok(c.label, `${c.name} label`);
        assert.ok(TYPES.has(c.type), `${c.name} type ${c.type}`);
      }
      assert.ok(spec.columns.some(c => c.required), 'has a required field');
      assert.ok(spec.columns.some(c => c.list), 'has a list column');
    });
    test(`${name}: order columns exist`, () => {
      const names = new Set([...spec.columns.map(c => c.name), 'id']);
      for (const part of spec.order.split(',')) assert.ok(names.has(part.split('.')[0]), part);
    });
  }
});

describe('cleanRow', () => {
  test('unknown table', () => {
    assert.throws(() => cleanRow('nope', {}), InputError);
  });
  test('non-object input', () => {
    for (const bad of [null, undefined, 'x', 5, []]) assert.throws(() => cleanRow('contacts', bad), InputError);
  });
  test('required field missing / blank', () => {
    assert.throws(() => cleanRow('contacts', {}), /หน่วยงาน/);
    assert.throws(() => cleanRow('contacts', { unit: '   ' }), InputError);
    assert.throws(() => cleanRow('contacts', { unit: null }), InputError);
  });
  test('partial allows missing required but not blank ones', () => {
    assert.deepEqual(cleanRow('contacts', { phone: '1' }, { partial: true }), { phone: '1' });
    assert.throws(() => cleanRow('contacts', { unit: '' }, { partial: true }), InputError);
  });
  test('unknown fields dropped (incl. id, updated_at)', () => {
    assert.deepEqual(cleanRow('contacts', { unit: 'U', id: 9, updated_at: 'x', evil: 1 }), { unit: 'U' });
  });
  test('empty optional becomes null, values trimmed', () => {
    assert.deepEqual(cleanRow('contacts', { unit: ' U ', phone: '  ', email: null }), { unit: 'U', phone: null, email: null });
  });
  test('int parsing', () => {
    const base = { academic_year: '2569', event: 'e' };
    assert.equal(cleanRow('academic_calendar', { ...base, semester: '2' }).semester, 2);
    assert.throws(() => cleanRow('academic_calendar', { ...base, semester: '1.5' }), /จำนวนเต็ม/);
    assert.throws(() => cleanRow('academic_calendar', { ...base, semester: 'abc' }), InputError);
  });
  test('number parsing', () => {
    assert.equal(cleanRow('internships', { type: 't', min_gpa: '2.5' }).min_gpa, 2.5);
    assert.throws(() => cleanRow('internships', { type: 't', min_gpa: 'x' }), /ตัวเลข/);
    assert.throws(() => cleanRow('internships', { type: 't', min_gpa: 'Infinity' }), InputError);
  });
  test('date parsing', () => {
    const base = { academic_year: '2569', event: 'e', semester: 1 };
    assert.equal(cleanRow('academic_calendar', { ...base, start_date: '2026-08-01' }).start_date, '2026-08-01');
    for (const bad of ['01/08/2026', '2026-13-01', '2026-8-1', 'x']) {
      assert.throws(() => cleanRow('academic_calendar', { ...base, start_date: bad }), InputError, bad);
    }
  });
  test('url parsing', () => {
    const base = { unit: 'u' };
    assert.throws(() => cleanRow('programs', { degree_level: 'a', major_name: 'b', source_url: 'ftp://x' }), InputError);
    assert.equal(cleanRow('programs', { degree_level: 'a', major_name: 'b', source_url: 'https://a.b/c' }).source_url, 'https://a.b/c');
    assert.throws(() => cleanRow('programs', { degree_level: 'a', major_name: 'b', source_url: 'http://a b' }), InputError);
    void base;
  });
  test('email parsing', () => {
    assert.equal(cleanRow('contacts', { unit: 'u', email: 'a@b.co' }).email, 'a@b.co');
    assert.throws(() => cleanRow('contacts', { unit: 'u', email: 'nope' }), /อีเมล/);
  });
  test('length limits: 500 text, 5000 longtext', () => {
    assert.doesNotThrow(() => cleanRow('contacts', { unit: 'a'.repeat(500) }));
    assert.throws(() => cleanRow('contacts', { unit: 'a'.repeat(501) }), /ยาวเกินไป/);
    const base = { degree_level: 'a', major_name: 'b' };
    assert.doesNotThrow(() => cleanRow('programs', { ...base, description: 'a'.repeat(5000) }));
    assert.throws(() => cleanRow('programs', { ...base, description: 'a'.repeat(5001) }), InputError);
  });
  test('numbers given as JS numbers work', () => {
    assert.equal(cleanRow('advisors', { role: 'r', major_name: 'm', advisor_name: 'n', year_level: 3 }).year_level, 3);
  });
});

describe('cleanSlug', () => {
  test('trims and turns whitespace into -', () => {
    assert.equal(cleanSlug('  a b   c '), 'a-b-c');
  });
  test('Thai letters and marks allowed', () => {
    assert.equal(cleanSlug('ค่าเล่าเรียน_2569.v1'), 'ค่าเล่าเรียน_2569.v1');
  });
  test('rejects empty, too long and illegal characters', () => {
    for (const bad of ['', '   ', null, undefined]) assert.throws(() => cleanSlug(bad), InputError);
    assert.throws(() => cleanSlug('a'.repeat(81)), /80/);
    assert.equal(cleanSlug('a'.repeat(80)).length, 80);
    for (const bad of ['a/b', 'a"b', 'a,b', 'a(b)', 'a&b', 'a*b']) assert.throws(() => cleanSlug(bad), InputError, bad);
  });
});
