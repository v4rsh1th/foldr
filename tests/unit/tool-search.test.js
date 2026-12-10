import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchTools } from '../../public/js/core/tool-search.js';
import { TOOLS } from '../../public/js/tools/tool-shell.js';

const titles = (query) => searchTools(TOOLS, query).map((tool) => tool.title);

test('plain words find the tool even without its name', () => {
  assert.deepEqual(titles('rotate'), ['Organize PDF']);
  assert.deepEqual(titles('signature'), ['Sign & Fill PDF']);
  assert.deepEqual(titles('mp3'), ['Video to Audio']);
  assert.deepEqual(titles('ocr'), ['Make PDF Searchable']);
  assert.deepEqual(titles('gps'), ['Remove Metadata']);
});

test('every word must match, tools named after it come first, and case and accents don’t matter', () => {
  assert.deepEqual(titles('shrink'), ['Compress PDF', 'Compress Images']);
  assert.deepEqual(titles('compress img'), ['Compress Images']);
  assert.deepEqual(titles('COMP'), ['Compress PDF', 'Compress Images']);
  assert.deepEqual(titles('jpg').slice(0, 2), ['Images to PDF', 'PDF to Images']);
  assert.deepEqual(titles('Récognise'), ['Make PDF Searchable']);
});

test('nothing for an empty query or unknown words', () => {
  assert.deepEqual(titles(''), []);
  assert.deepEqual(titles('   '), []);
  assert.deepEqual(titles('xyz'), []);
});

test('every tool has a short summary, a tab, and the Popular tab isn’t crowded', () => {
  for (const tool of TOOLS) {
    assert.ok(tool.summary && tool.summary.length <= 50, `${tool.id} summary: ${tool.summary}`);
    assert.ok(tool.keywords, `${tool.id} keywords`);
  }
  const popular = TOOLS.filter((tool) => tool.popular).length;
  assert.ok(popular >= 4 && popular <= 8, `${popular} popular tools`);
});
