import assert from 'node:assert/strict';
import test from 'node:test';
import { solvePlan } from './solver/engine.js';
import { comparePalletPlans, summary } from './solver/pallet-insights.js';
import { palletScore } from './solver/pallet-search.js';

const order = {
  mode: 'pallet',
  optimizationGoal: 'balanced-volume',
  products: [
    [520, 380, 310, 420, 8.5],
    [920, 480, 180, 160, 6.2],
    [680, 420, 760, 96, 22],
  ].map(([l, w, h, q, kg], i) => ({
    l,
    w,
    h,
    q,
    kg,
    sku: 'ABC'[i],
    rotate: true,
    side: i < 2,
    stackable: true,
    maxLayers: 99,
    group: 1,
  })),
  container: { l: 12032, w: 2352, h: 2698, kg: 26500, quantity: 1 },
  pallet: {
    l: 1200,
    w: 1000,
    qty: 20,
    heightMm: 144,
    maxH: 1800,
    gap: 50,
    packingMode: 'mixed-max',
    allowLooseCargo: true,
  },
};

test('试算保留原限高和库存，分别呈现体积、保守、整层增量及漏装款', async () => {
  const original = structuredClone(order);
  const base = summary(await solvePlan(order, { maxAttempts: 1 }));
  const rows = [];
  const skipped = await comparePalletPlans(order, base, row => rows.push(row));
  assert.equal(skipped, 0);
  assert.deepEqual(order, original);
  assert.ok(base.count >= 407 && base.counts.every(Boolean));
  const dense = rows.find(r => r.goal === 'max-volume');
  assert.ok(dense.ratio >= base.ratio && dense.counts[1] === 0);
  assert.ok(rows.some(r => r.conservative && r.count < base.count));
  assert.ok(rows.some(r => r.height?.maxH === 2424 && r.count >= 560 && r.ratio > 0.64));
  assert.ok(rows.every(r => r.pallets <= 20));
  assert.throws(() => summary({ audit: { valid: false } }), /未通过/);
});

test('按实际库存逐个试算规格，无效候选不混入对比', async () => {
  const input = {
    ...order,
    container: { ...order.container, doorHeightMm: 1800 },
    pallet: { ...order.pallet, qty: 1, alternatives: [{ l: 1200, w: 800, qty: 2 }] },
  };
  const base = summary(await solvePlan(input, { maxAttempts: 1 }));
  const rows = [];
  const skipped = await comparePalletPlans(
    input,
    base,
    row => rows.push(row),
    (trial, controls) =>
      trial.pallet.conservative ? Promise.reject(new Error('中断')) : solvePlan(trial, controls)
  );
  assert.equal(skipped, 1);
  assert.deepEqual(
    rows.filter(r => r.stock).map(r => [r.stock.w, r.pallets]),
    [
      [1000, 1],
      [800, 2],
    ]
  );
  assert.ok(!rows.some(r => r.height || r.conservative));
  assert.equal(input.pallet.alternatives[0].qty, 2);
});

test('补装方案优先比较关闭、限一层，保留用户权限、限重和整托限高', async () => {
  const topOff = { enabled: true, maxLayers: 0, clearanceMm: 200, maxBoxKg: 10, mixed: false };
  const input = { ...order, pallet: { ...order.pallet, topOff } };
  const result = await solvePlan(input, { maxAttempts: 1 });
  const rows = [], trials = [];
  const skipped = await comparePalletPlans(input, summary(result), row => rows.push(row), async trial => {
    trials.push(trial.pallet);
    return result;
  });
  assert.equal(skipped, 0);
  assert.ok(rows[0].withoutTopOff && rows[1].oneLayer);
  assert.equal(trials[0].topOff, undefined);
  assert.deepEqual(trials[1].topOff, { ...topOff, maxLayers: 1 });
  assert.ok(trials.every(p => p.maxH === 1800));
  assert.equal(input.pallet.topOff.maxLayers, 0);
});

test('保持原箱体积口径，并按优化目标选择少托或留出门侧余长', async () => {
  const input = {
    ...order,
    pallet: { ...order.pallet, toleranceMm: 3 },
    products: [{ ...order.products[0], q: 3 }],
  };
  const plan = await solvePlan(input, { maxAttempts: 1 });
  assert.equal(plan.metrics.loadedVolumeMm3, 3 * 520 * 380 * 310);
  const score = (r, goal) => palletScore(r, { ...input, optimizationGoal: goal });
  const extra = { ...plan, palletPlacements: [...plan.palletPlacements, {}] };
  assert.ok(score(plan, 'min-pallets')[1] > score(extra, 'min-pallets')[1]);
  const longer = structuredClone(plan);
  longer.metrics.containerDiagnostics[0].occupiedLengthMm += 40;
  assert.ok(score(plan, 'door-space')[3] > score(longer, 'door-space')[3]);
});
