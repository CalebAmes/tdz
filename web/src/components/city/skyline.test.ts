import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHUNK, LAYERS, buildChunk } from './skyline.ts';

const SEED = 42;
const HORIZON = 300;

test('the same chunk is always the same skyline', () => {
  for (const layer of LAYERS) {
    assert.deepEqual(buildChunk(layer, 7, HORIZON, SEED), buildChunk(layer, 7, HORIZON, SEED));
  }
});

test('neighbouring chunks and other seeds differ (no visible tiling)', () => {
  const shape = (i: number, seed = SEED) => buildChunk(LAYERS[3]!, i, HORIZON, seed).map((b) => [b.x, b.w, b.h].join(':')).join(' ');
  const seen = new Set(Array.from({ length: 50 }, (_, i) => shape(i)));
  assert.equal(seen.size, 50);
  assert.notEqual(shape(0), shape(0, SEED + 1));
});

test('buildings stay inside their chunk, side by side, and below a sane height', () => {
  for (const layer of LAYERS) {
    for (let i = -20; i < 20; i++) {
      let right = 0;
      for (const b of buildChunk(layer, i, HORIZON, SEED)) {
        assert.ok(b.x >= right, 'no overlap');
        assert.ok(b.w >= 6 && b.x + b.w <= CHUNK, 'inside the chunk');
        assert.ok(b.h > 0 && b.h <= layer.maxH * HORIZON * 1.05 + 1, 'height within the layer');
        right = b.x + b.w;
      }
    }
  }
});

test('windows fit their building, and lit ones carry a known colour', () => {
  for (const layer of LAYERS) {
    for (let i = 0; i < 20; i++) {
      for (const b of buildChunk(layer, i, HORIZON, SEED)) {
        const g = b.windows;
        if (!g) continue;
        assert.equal(g.lit.length, g.cols * g.rows);
        assert.ok(g.x >= 0 && g.x + (g.cols - 1) * g.pitchX + g.w <= b.w, 'windows inside the walls');
        assert.ok(g.y + (g.rows - 1) * g.pitchY + g.h <= b.h, 'windows below the roof');
        for (const c of g.lit) assert.ok(c >= 0 && c <= 4);
      }
    }
  }
});

test('warning lights sit on the roofs of the taller buildings', () => {
  const near = Array.from({ length: 30 }, (_, i) => buildChunk(LAYERS[3]!, i, HORIZON, SEED)).flat();
  assert.ok(near.some((b) => b.beacons.length > 0));
  for (const b of near) {
    for (const p of b.beacons) {
      assert.ok(p.y >= b.h, 'at or above the roof');
      assert.ok(p.x >= 0 && p.x < b.w, 'over the building');
    }
  }
});
