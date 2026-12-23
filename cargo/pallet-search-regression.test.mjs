import assert from 'node:assert/strict';
import test from 'node:test';
import { assessPlan, solvePlan } from './solver/engine.js';

const carton = (sku, l, w, h, q, kg = 10, rotate = false, side = false) => ({
  sku,
  name: sku,
  l,
  w,
  h,
  q,
  kg,
  rotate,
  side,
  group: 1,
  stackable: true,
  maxLayers: 99,
});
const order = [
  carton('A', 520, 380, 310, 420, 8.5, true, true),
  carton('B', 920, 480, 180, 160, 6.2, true, true),
  carton('C', 680, 420, 760, 96, 22, true),
];
const config = (products = order, pallet = {}, container = {}, goal = 'complete-order') => ({
  mode: 'pallet',
  optimizationGoal: goal,
  products,
  container: { l: 12032, w: 2352, h: 2698, kg: 26500, quantity: 1, ...container },
  pallet: {
    l: 1200,
    w: 1000,
    qty: 20,
    maxH: 1800,
    heightMm: 144,
    gap: 50,
    packingMode: 'mixed-max',
    allowLooseCargo: true,
    ...pallet,
  },
});
async function checked(input, controls) {
  const result = await solvePlan(input, controls);
  assert.ok(result.audit.valid && result.operations.valid);
  assert.equal(result.sceneItems.length, result.placements.length + result.palletsUsed);
  assert.equal(result.loadingSteps.length, result.palletsUsed);
  assert.equal(result.loadingSteps.flatMap(s => s.placementIndices).length, result.placements.length);
  assert.ok(assessPlan(input, result).audit.valid);
  return result;
}

test('历史原单使用两种托向、三款按比例齐发，续柜后整单守恒', async () => {
  const first = await checked(config());
  assert.ok(first.loadedByProduct.every((n,i)=>n >= [245,93,56][i]));
  assert.ok(first.placements.length >= 407 && first.metrics.volumeRatio > 0.46);
  assert.equal(first.palletPlacements.filter(p => p.rotated).length, 11);
  assert.equal(first.metrics.containerDiagnostics[0].doorFreeLengthMm, 532);
  assert.equal(first.palletsUsed, 20);
  assert.ok(first.search.attempts > 1);
  assert.equal(first.audit.minimumSupportRatio, 1);
  assert.ok(first.unloaded.every(i => i.reasonCode === 'PALLET_SUPPLY'));
  const all = await checked(config(order, { qty: 34 }, { quantity: 2 }));
  assert.deepEqual(all.loadedByProduct, [420, 160, 96]);
  assert.deepEqual(all.metrics.containerDiagnostics.map(d => d.palletsUsed), [20,14]);
  assert.ok(all.metrics.containerDiagnostics[0].loadedCount >= 407);
  assert.equal(all.unloaded.length, 0);
  assert.ok(all.sceneItems.every(i => i.palletId && i.loadSequence));
});

test('不同目标、留边和保守模式均从相同原始参数求解', async () => {
  const count = await checked(config(order, {}, {}, 'max-count'), { maxAttempts: 1 });
  assert.ok(count.placements.length >= 535);
  const edge = await checked(config(order, { edgeMm: 10 }), { maxAttempts: 1 });
  assert.ok(edge.placements.length >= 370);
  const safe = await checked(config(order, { conservative: true, allowStack: true }), { maxAttempts: 1 });
  assert.ok(safe.placements.length >= 348);
  assert.ok(safe.placements.every(b => !b.orientation.sideLoaded));
  assert.equal(order[0].side, true);
  const pure = await checked(config(order, {}, {}, 'min-mixed'), { maxAttempts: 1 });
  assert.equal(pure.palletsUsed, 20);
  assert.ok(pure.loadedByProduct.every(Boolean));
  for (const step of pure.loadingSteps)
    assert.equal(new Set(step.placementIndices.map(i => pure.placements[i].productIndex)).size, 1);
  const grouped = await checked(config(order, { qty: 39 }, { quantity: 2 }, 'group-sku'), { maxAttempts: 1 });
  assert.deepEqual(grouped.loadedByProduct, [420, 160, 96]);
  assert.equal(grouped.palletsUsed, 39);
  for (const step of grouped.loadingSteps)
    assert.equal(new Set(step.placementIndices.map(i => grouped.placements[i].productIndex)).size, 1);
});

test('空托可先旋转，箱子保持原向；进叉方向与公差会排除不可行尺寸', async () => {
  const products = [carton('N', 1000, 1200, 300, 1)];
  const loaded = await checked(config(products, { qty: 1 }));
  assert.ok(loaded.palletPlacements[0].rotated);
  assert.equal(loaded.placements[0].orientation.code, 'LWH');
  for (const p of [{ forkEntry: 'short' }, { toleranceMm: 1 }, { edgeMm: 1 }]) {
    const r = await checked(config(products, p));
    assert.equal(r.placements.length, 0);
  }
  const result = await checked(config([carton('N', 490, 450, 300, 2)], { toleranceMm: 5 }));
  assert.equal(result.placements[0].orientation.heightMm, 305);
});

test('一条通道没有余货时另一条继续装，整层尾托不丢失', async () => {
  const r = await checked(config([carton('A', 1200, 1000, 1000, 9), carton('B', 1000, 1200, 1000, 1)], { qty: 10 }));
  assert.deepEqual(r.loadedByProduct, [9, 1]);
  const full = await checked(
    config([carton('A', 600, 500, 600, 13)], { qty: 2, allowLooseCargo: false, forkEntry: 'short' })
  );
  assert.deepEqual(full.loadedByProduct, [12]);
  const payload = await checked(
    config(
      [{ ...carton('A', 100, 100, 100, 16, 1), maxLayers: 2 }],
      { qty: 2, l: 200, w: 200, maxLoadKg: 8, emptyWeightKg: 1, allowLooseCargo: false },
      { l: 550, w: 200, h: 500, kg: 14 }
    )
  );
  assert.deepEqual(payload.loadedByProduct, [12]);
});

test('按原重量计算载荷，支持降低列高后混装', async () => {
  const r = await checked(config([carton('A', 1200, 1000, 200, 3, 10.0004)], { qty: 1, maxLoadKg: 30 }));
  assert.deepEqual(r.loadedByProduct, [2]);
  const mix = await checked(
    config([carton('A', 600, 1000, 300, 2), carton('B', 600, 1000, 400, 2)], { qty: 1, maxLoadKg: 20 })
  );
  assert.deepEqual(mix.loadedByProduct, [1, 1]);
});

test('叠托仅在显式开启、支撑完整、已知承重且层数允许时增加装量', async () => {
  const box = { ...carton('A', 1200, 1000, 300, 4), maxLayers: 3, maxTopKg: 100 };
  const deck = { qty: 2, maxH: 800, emptyWeightKg: 1, maxLoadKg: 100, maxTopKg: 100, allowStack: true };
  const c = { l: 1200, w: 1000, h: 1600 };
  const r = await checked(config([box], deck, c));
  assert.deepEqual(r.loadedByProduct, [3]);
  assert.deepEqual(
    r.loadingSteps.map(s => s.z),
    [0, 744]
  );
  for (const override of [{ allowStack: false }, { maxTopKg: null }, { maxTopKg: 9 }]) {
    assert.deepEqual((await checked(config([box], { ...deck, ...override }, c))).loadedByProduct, [2]);
  }
});
