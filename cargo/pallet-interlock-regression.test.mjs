import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeInput } from './solver/core.js';
import { solvePlan } from './solver/engine.js';
import { palletPatterns } from './solver/pallet-patterns.js';
import { planningInput } from './solver/pallet-search.js';

const order = [
  { sku: 'small', l: 520, w: 380, h: 310, q: 420, kg: 8.5, rotate: true, side: true },
  { sku: 'flat', l: 920, w: 480, h: 180, q: 160, kg: 6.2, rotate: true, side: true },
  { sku: 'upright', l: 680, w: 420, h: 760, q: 96, kg: 22, rotate: true, side: false },
];
function candidates(input, slot, height, grams = 1e6, stopped = () => false) {
  const plan = planningInput({ container: { l: 12032, w: 2352, h: 2698, kg: 26500, quantity: 1 }, ...input });
  const { products } = normalizeInput(plan);
  return palletPatterns(
    plan,
    products,
    products.map((_, i) => i),
    slot,
    grams,
    height,
    stopped
  );
}

test('两种托向与等比缩放都能找到风车、跨列补箱和普通分区', () => {
  for (const scale of [1, 0.5]) {
    const products = order.map(p => ({ ...p, l: p.l * scale, w: p.w * scale, h: p.h * scale }));
    for (const [l, w] of [
      [1200, 1000],
      [1000, 1200],
    ]) {
      const input = { mode: 'pallet', products, pallet: { packingMode: 'mixed-max' } };
      const patterns = candidates(input, { l: l * scale, w: w * scale }, 1656 * scale);
      const keys = new Set(patterns.map(p => p.counts.join()));
      for (const key of ['15,0,4', '22,0,2', '13,12,0', '0,22,0']) assert.ok(keys.has(key), key);
    }
  }
});

test('跨列顶箱的重量按接触面积分摊，承重和层数边界均由独立校验复核', async () => {
  // 480 mm 跨 180 + 180 + 120 mm，最大分摊为 180/480。底箱顶载是 (2 + 180/480) × 6.2 kg。
  const product = { ...order[1], q: 10, maxLayers: 4, maxTopKg: 14.725 };
  const pallet = { l: 540, w: 920, qty: 1, maxH: 1764, heightMm: 144, maxLoadKg: 62, packingMode: 'single-sku' };
  const input = {
    mode: 'pallet',
    products: [product],
    pallet,
    container: { l: 540, w: 920, h: 2000, kg: 100, quantity: 1 },
  };
  const result = await solvePlan(input);
  assert.ok(result.audit.valid && result.operations.valid);
  assert.equal(result.placements.length, 10);
  assert.equal(result.audit.minimumSupportRatio, 1);
  assert.equal(result.palletPlacements[0].totalHeightMm, 1764);
  assert.equal(result.placements.at(-1).z, 144 + 1440);

  for (const [box, deck, slot, h, weight] of [
    [{ maxTopKg: 14.724 }],
    [{ maxLayers: 3 }],
    [{ stackable: false }],
    [{ q: 9 }],
    [{}, { edgeMm: 1 }],
    [{}, { toleranceMm: 1 }],
    [{}, { allowLooseCargo: false }],
    [{}, {}, { maxLayers: 3 }],
    [{}, {}, {}, 1619],
    [{}, {}, {}, 1620, 61999],
  ]) {
    const settings = { ...input, products: [{ ...product, ...box }], pallet: { ...pallet, ...deck } };
    const patterns = candidates(settings, { l: 540, w: 920, ...slot }, h ?? 1620, weight);
    assert.ok(patterns.every(p => p.size < 10 && !p.columns.some(c => c.z)));
  }
});

test('同款和整层模式不会混货，停止搜索后不继续枚举风车', () => {
  const input = { mode: 'pallet', products: order, pallet: { packingMode: 'single-sku' } };
  const deck = { l: 1200, w: 1000 };
  const pure = candidates(input, deck, 1656);
  assert.ok(pure.every(p => p.kinds === 1));
  assert.ok(pure.some(p => p.counts[1] === 22));
  const full = candidates({ ...input, pallet: { allowLooseCargo: false } }, deck, 1656);
  assert.ok(full.every(p => p.kinds === 1 && p.columns.every(c => !c.z && c.o === p.columns[0].o)));
  assert.deepEqual(
    candidates(input, deck, 1656, 1e6, () => true),
    []
  );
});
