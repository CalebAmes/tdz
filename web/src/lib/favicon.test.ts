import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dotGeometry } from './favicon.ts';

test('the dot and its rim stay inside the icon, in the top right corner', () => {
  for (const size of [16, 32, 64, 180]) {
    const { cx, cy, r, ring } = dotGeometry(size);
    assert.ok(cx + r + ring <= size, 'right edge at ' + size);
    assert.ok(cy - r - ring >= 0, 'top edge at ' + size);
    assert.ok(cx > size / 2 && cy < size / 2, 'top right at ' + size);
    assert.ok(r >= 3, 'large enough to see at ' + size);
  }
});
