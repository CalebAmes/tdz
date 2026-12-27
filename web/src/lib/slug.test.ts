import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSlugger, slugify } from './slug.ts';

test('slugify follows the usual markdown anchors', () => {
  assert.equal(slugify('Before you start'), 'before-you-start');
  assert.equal(slugify('  Rollback!  '), 'rollback');
  assert.equal(slugify('What is "in scope"? (v2.1)'), 'what-is-in-scope-v21');
  assert.equal(slugify('snake_case and kebab-case'), 'snake_case-and-kebab-case');
  assert.equal(slugify('手順 その1'), '手順-その1');
});

test('the same heading twice gets numbered anchors', () => {
  const slug = createSlugger();
  assert.deepEqual(['Notes', 'Notes', 'notes', 'Notes 1', '???', '!!!'].map(slug), ['notes', 'notes-1', 'notes-2', 'notes-1-1', 'section', 'section-1']);
});
