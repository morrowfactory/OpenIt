import assert from 'node:assert/strict';
import test from 'node:test';
import { heightCandidates } from './solver/pallet-heights.js';

const order = [
  { sku: 'A', l: 520, w: 380, h: 310, q: 420, kg: 8.5, rotate: true, side: true },
  { sku: 'B', l: 920, w: 480, h: 180, q: 160, kg: 6.2, rotate: true, side: true },
  { sku: 'C', l: 680, w: 420, h: 760, q: 96, kg: 22, rotate: true, side: false },
];
const sample = (pallet = {}, container = {}, product = {}) => ({
  mode: 'pallet',
  products: [{ ...order[2], ...product }],
  pallet: { l: 1200, w: 1000, qty: 20, maxH: 1800, heightMm: 144, gap: 50, ...pallet },
  container: { l: 12032, w: 2352, h: 2698, kg: 26500, quantity: 1, ...container },
});

test('优先按各款整层增幅选取含托限高，去重且不改写原单', () => {
  const input = { ...sample(), products: order };
  const before = structuredClone(input);
  const heights = heightCandidates(input);
  assert.deepEqual(heights[0], { maxH: 2424, sku: 'C', layers: 3, perLayer: 2, typeIndex: 0 });
  assert.equal(new Set(heights.slice(0, 3).map(h => h.sku)).size, 3);
  assert.equal(new Set(heights.map(h => h.maxH)).size, 5);
  assert.ok(heights.every(h => Number.isInteger(h.maxH) && h.maxH > 1800 && h.maxH <= 2698));
  assert.deepEqual(input, before);
});

test('未达到整层库存或超出限高、承重和实际托面时不建议抬高', () => {
  const fits = sample({ maxLoadKg: 132 }, { doorHeightMm: 2424 }, { q: 6, maxTopKg: 44 });
  assert.equal(heightCandidates(fits)[0].maxH, 2424);
  for (const input of [
    { ...fits, mode: 'loose' },
    sample({ qty: 0 }),
    sample({ maxH: 2424 }),
    sample({}, { h: 2423 }),
    sample({}, { doorHeightMm: 2423 }),
    sample({}, { doorWidthMm: 999 }),
    sample({ maxLoadKg: 131.999 }),
    sample({ emptyWeightKg: 20 }, { kg: 151.999 }),
    sample({}, { maxFloorLoadKgM2: 109.99 }),
    sample({}, {}, { q: 5 }),
    sample({}, {}, { maxTopKg: 43.999 }),
    sample({}, {}, { maxLayers: 2 }),
    sample({}, {}, { stackable: false }),
  ])
    assert.deepEqual(heightCandidates(input), []);
});

test('公差留边、进叉、旋转与备选托面共同决定临界高度', () => {
  const pallet = {
    qty: 0,
    alternatives: [{ l: 700, w: 440, qty: 1 }],
    edgeMm: 9,
    toleranceMm: 1,
    forkEntry: 'long',
  };
  const result = heightCandidates(sample(pallet));
  assert.deepEqual(result, [{ maxH: 2427, sku: 'C', layers: 3, perLayer: 1, typeIndex: 1 }]);
  assert.deepEqual(heightCandidates(sample(pallet, {}, { rotate: false })), []);
  assert.deepEqual(heightCandidates(sample({ ...pallet, edgeMm: 10 })), []);
  assert.deepEqual(heightCandidates(sample({ ...pallet, conservative: true })), []);
});
