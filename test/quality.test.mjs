// Unit tests for the fidelity tiers (three/dune-quality.js). Run: npm run test:unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIDELITY, resolveFidelity, fidelity, pixelRatioFor, terrainFor } from '../three/dune-quality.js';

test('names resolve as the shadow scale does, and anything else is super', () => {
  assert.deepEqual(FIDELITY, ['low', 'mid', 'high', 'super', 'super-duper']);
  for (const [q, want] of [['low', 'low'], ['MID', 'mid'], ['Super Duper', 'super-duper'], ['super_duper', 'super-duper'],
    ['superduper', 'super-duper'], [0, 'low'], ['4', 'super-duper'], [9, 'super-duper'], [-3, 'low'],
    ['ultra', 'super'], ['', 'super'], [null, 'super'], [undefined, 'super'], [NaN, 'super']]) assert.equal(resolveFidelity(q), want, String(q));
});

test('super is today: no pixel budget, ratio 1.5, scale 0.67, 4x MSAA, super shadows, full mesh', () => {
  assert.deepEqual(fidelity(), { tier: 'super', label: 'Super', pixels: { ratio: 1.5, budget: Infinity }, terrain: { coarse: false },
    lighting: { shadowQuality: 'super', renderScale: 0.67, settings: { aa: '4-msaa' } } });
  assert.deepEqual(fidelity('ultra'), fidelity('super'));
});

test('each step down costs no more than the one above', () => {
  const t = FIDELITY.map((n) => fidelity(n));
  for (let i = 1; i < t.length; i++) {
    assert.ok(t[i - 1].pixels.budget <= t[i].pixels.budget);
    assert.ok(t[i - 1].lighting.renderScale <= t[i].lighting.renderScale);
  }
});

test('fidelity() hands out a copy', () => { fidelity('low').pixels.budget = 1; assert.equal(fidelity('low').pixels.budget, 1500000); });

test('the pixel ratio keeps the canvas inside the budget and never passes the display', () => {
  assert.equal(pixelRatioFor('super', 2250, 1311, 1.6), 1.5);          // today
  assert.equal(pixelRatioFor('super-duper', 2250, 1311, 1.6), 1.6);
  assert.equal(pixelRatioFor('super', 1280, 800, 1), 1);
  const r = pixelRatioFor('high', 2250, 1311, 1.6);
  assert.ok(2250 * 1311 * r * r <= 3300000 * 1.001 && r > 1.05);
  assert.equal(pixelRatioFor('low', 5120, 2880, 2), 0.5);              // the floor
  assert.equal(pixelRatioFor('low', 800, 600, 1), 1);
  assert.equal(pixelRatioFor('low', 0, 0, 2), 1.5);                    // nothing to divide by
});

test('a coarse tier halves a fine mesh and adds a level; a coarse mesh is left alone', () => {
  assert.deepEqual(terrainFor('low', { grid: 512, levels: 11 }), { grid: 256, levels: 12 });
  assert.deepEqual(terrainFor('mid', { grid: 128, levels: 7 }), { grid: 128, levels: 7 });
  assert.deepEqual(terrainFor('high', { grid: 512, levels: 11 }), { grid: 512, levels: 11 });
});

test('a name that only an object prototype has is not a tier', () => {
  for (const q of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(resolveFidelity(q), 'super', q);
    assert.equal(pixelRatioFor(q, 2250, 1311, 1.6), 1.5, q);
    assert.equal(fidelity(q).label, 'Super', q);
  }
});
