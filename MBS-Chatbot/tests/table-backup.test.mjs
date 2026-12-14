// The files of the admin page's table backup (.zip): CSV to read, SQL to put the rows back.
// The SQL is checked here as text; it was also run against a real Postgres when written (see README).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, restoreSql, backupFiles } from '../js/table-backup.js';

const STAMP = '14 ธ.ค. 2569 10:30 น.';

describe('CSV for Excel', () => {
  test('starts with a BOM so Excel reads Thai, uses CRLF, and has one header row', () => {
    const csv = toCsv([{ id: 1, unit: 'ฝ่ายวิชาการ' }, { id: 2, unit: 'งานทะเบียน' }]);
    assert.ok(csv.startsWith('﻿'));
    assert.equal(csv.slice(1), 'id,unit\r\n1,ฝ่ายวิชาการ\r\n2,งานทะเบียน\r\n');
  });

  test('quotes commas, quotes and line breaks; empty for null', () => {
    const csv = toCsv([{ a: 'x, y', b: 'he said "hi"', c: 'line1\nline2', d: null, e: 3.5 }]);
    assert.equal(csv.slice(1), 'a,b,c,d,e\r\n"x, y","he said ""hi""","line1\nline2",,3.5\r\n');
  });

  test('a column only some rows have still gets a header and empty cells', () => {
    const csv = toCsv([{ id: 1 }, { id: 2, note: 'n' }]);
    assert.equal(csv.slice(1), 'id,note\r\n1,\r\n2,n\r\n');
  });

  test('a table with no rows is an empty file with the BOM only', () => {
    assert.equal(toCsv([]), '﻿');
  });
});

describe('SQL that puts the rows back', () => {
  const rows = [
    { id: 4, unit: 'ฝ่ายวิชาการ', phone: '043-754333', email: null, updated_at: '2026-12-01T03:00:00+00:00' },
    { id: 9, unit: "O'Neil, \"x\"", phone: null, email: 'a@b.c', updated_at: '2026-12-02T03:00:00+00:00' },
  ];

  test('replaces the table inside one transaction and moves the id counter past the last row', () => {
    const sql = restoreSql('contacts', rows, { label: 'ช่องทางติดต่อ', stamp: STAMP });
    assert.match(sql, /^-- /);
    assert.ok(sql.includes(STAMP));
    const body = sql.split('\n').filter(l => !l.startsWith('--')).join('\n');
    const order = ['begin;', 'delete from contacts;', 'insert into contacts', 'setval', 'commit;'].map(s => body.indexOf(s));
    assert.ok(order.every(i => i >= 0), JSON.stringify(order));
    assert.deepEqual([...order].sort((a, b) => a - b), order);
    assert.match(body, /select setval\(pg_get_serial_sequence\('contacts', 'id'\), coalesce\(max\(id\), 0\) \+ 1, false\) from contacts;/);
  });

  test('inserts exactly the columns the backup has, from the JSON of every row', () => {
    const sql = restoreSql('contacts', rows, { label: 'ช่องทางติดต่อ', stamp: STAMP });
    assert.match(sql, /insert into contacts \(id, unit, phone, email, updated_at\)\nselect id, unit, phone, email, updated_at\nfrom jsonb_populate_recordset\(null::contacts, \$mbs\$/);
    const json = sql.slice(sql.indexOf('$mbs$') + 5, sql.lastIndexOf('$mbs$'));
    assert.deepEqual(JSON.parse(json), rows);
    assert.match(sql, /\$mbs\$::jsonb\);/);
  });

  test('picks a different quote tag when the data itself contains $mbs$', () => {
    const tricky = [{ id: 1, unit: 'price $mbs$ and $mbs1$' }];
    const sql = restoreSql('contacts', tricky, { label: 'x', stamp: STAMP });
    assert.ok(!sql.includes('$mbs$::jsonb'));
    const tag = sql.match(/null::contacts, (\$mbs\d+\$)/)[1];
    assert.equal(tag, '$mbs2$');
    const json = sql.slice(sql.indexOf(tag) + tag.length, sql.lastIndexOf(tag));
    assert.deepEqual(JSON.parse(json), tricky);
  });

  test('an empty table is emptied, with nothing to insert', () => {
    const sql = restoreSql('contacts', [], { label: 'x', stamp: STAMP });
    assert.ok(sql.includes('delete from contacts;'));
    assert.ok(!sql.includes('insert into'));
    assert.ok(sql.includes('setval'));
  });

  test('refuses a table or column name that is not a plain identifier', () => {
    assert.throws(() => restoreSql('contacts; drop table x', rows, { label: 'x', stamp: STAMP }), /table/);
    assert.throws(() => restoreSql('contacts', [{ id: 1, 'a b': 1 }], { label: 'x', stamp: STAMP }), /column/);
  });
});

describe('the files in the backup', () => {
  const tables = {
    contacts: { label: 'ช่องทางติดต่อ', rows: [{ id: 1, unit: 'U' }] },
    courses: { label: 'รายวิชา', rows: [] },
  };

  test('one SQL and one CSV per table plus a README, in a fixed order', () => {
    const files = backupFiles(tables, { stamp: STAMP });
    assert.deepEqual(files.map(f => f.name), ['README.txt', 'sql/contacts.sql', 'sql/courses.sql', 'csv/contacts.csv', 'csv/courses.csv']);
    assert.ok(files.every(f => typeof f.text === 'string' && f.text.length > 0));
  });

  test('the README says when, how many rows, and how to restore', () => {
    const readme = backupFiles(tables, { stamp: STAMP })[0].text;
    assert.ok(readme.includes(STAMP));
    assert.match(readme, /ช่องทางติดต่อ \(contacts\) 1 แถว/);
    assert.match(readme, /รายวิชา \(courses\) 0 แถว/);
    assert.match(readme, /SQL Editor/);
    assert.match(readme, /seed_real\.sql/);
  });
});
