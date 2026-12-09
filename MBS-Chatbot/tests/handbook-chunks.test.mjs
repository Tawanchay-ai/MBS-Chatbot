import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { chunkDoc, docTitle, PLACEHOLDER } from '../js/handbook-chunks.js';

describe('docTitle', () => {
  test('returns first # heading', () => {
    assert.equal(docTitle('# เรื่อง A\n\n## ย่อย'), 'เรื่อง A');
  });
  test('ignores ## headings and falls back', () => {
    assert.equal(docTitle('## sub only', 'fb'), 'fb');
    assert.equal(docTitle('', 'fb'), 'fb');
    assert.equal(docTitle(null), '');
  });
  test('handles CRLF and finds heading mid-text', () => {
    assert.equal(docTitle('x\r\n# T\r\ny'), 'T');
  });
});

describe('chunkDoc', () => {
  const md = `# คู่มือ
> ที่มา: เว็บ
> อัปเดต: 2569

แนะนำสั้น ๆ

## หัวข้อ 1
เนื้อหา 1

## หัวข้อ 2

เนื้อหา 2 บรรทัด 1
บรรทัด 2
`;
  test('intro + one chunk per ## section', () => {
    const c = chunkDoc('guide', md);
    assert.equal(c.length, 3);
    assert.deepEqual(c[0], { source: 'guide', topic: 'คู่มือ', heading: 'คู่มือ', content: 'คู่มือ\n\nแนะนำสั้น ๆ' });
    assert.equal(c[1].heading, 'หัวข้อ 1');
    assert.equal(c[1].content, 'หัวข้อ 1\n\nเนื้อหา 1');
    assert.equal(c[2].heading, 'หัวข้อ 2');
    assert.equal(c[2].content, 'หัวข้อ 2\n\nเนื้อหา 2 บรรทัด 1\nบรรทัด 2');
    for (const x of c) { assert.equal(x.source, 'guide'); assert.equal(x.topic, 'คู่มือ'); }
  });
  test('quote lines dropped from intro', () => {
    assert.ok(!chunkDoc('g', md)[0].content.includes('ที่มา'));
  });
  test('no intro text -> no intro chunk', () => {
    const c = chunkDoc('g', '# T\n> src\n\n## A\nbody');
    assert.equal(c.length, 1);
    assert.equal(c[0].heading, 'A');
  });
  test('empty sections skipped', () => {
    const c = chunkDoc('g', '# T\n\n## Empty\n\n## Full\nx');
    assert.deepEqual(c.map(x => x.heading), ['Full']);
  });
  test('CRLF normalised', () => {
    const c = chunkDoc('g', '# T\r\n\r\n## A\r\nbody\r\n');
    assert.equal(c[0].content, 'A\n\nbody');
  });
  test('title falls back to slug; empty input yields no chunks', () => {
    assert.equal(chunkDoc('slug', '## A\nx')[0].topic, 'slug');
    assert.deepEqual(chunkDoc('s', ''), []);
    assert.deepEqual(chunkDoc('s', null), []);
  });
  test('### subheadings stay inside their ## chunk', () => {
    const c = chunkDoc('g', '# T\n## A\nx\n### sub\ny');
    assert.equal(c.length, 1);
    assert.ok(c[0].content.includes('### sub'));
  });
  test('"##" without following space is not a split point', () => {
    const c = chunkDoc('g', '# T\n\nintro\n##nospace\n## A\nx');
    assert.equal(c.length, 2);
    assert.ok(c[0].content.includes('##nospace'));
  });
});

test('PLACEHOLDER constant', () => {
  assert.equal(PLACEHOLDER, '[กรอก:');
});
