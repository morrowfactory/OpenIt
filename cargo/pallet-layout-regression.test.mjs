import test from 'node:test';
import assert from 'node:assert/strict';
import { deckLayouts } from './solver/pallet-layout.js?v=pallet-2';
import { validateResult } from './solver/validation.js?v=pallet-2';
import { diagnoseOperations } from './solver/operations.js?v=pallet-2';
import { buildPalletGuide, palletPrintHtml } from './solver/pallet-guide.js?v=pallet-2';
import { solvePlan } from './solver/engine.js?v=pallet-2';

const base = {
  mode: 'pallet',
  container: { l: 12032, w: 2352, h: 2698, kg: 26500, quantity: 1 },
  pallet: { l: 1200, w: 1000, qty: 20, maxH: 1800, gap: 50 },
};

test('单规格 40HQ 保留 9+11 横纵混排，装入顺序从柜内向柜门推进', () => {
  const [first] = deckLayouts(base);
  assert.equal(first.length, 20);
  assert.equal(first.filter(s => s.rotated).length, 11);
  assert.ok(first.every((s, i) => !s.typeIndex && (!i || first[i - 1].x <= s.x)));
  assert.equal(Math.max(...first.map(s => s.x + s.l)), 11500);
});

test('多规格同时提供单独和混合装柜，按类型约束方向、净距、柜门及库存', () => {
  const alternatives = [{ l: 1200, w: 800, qty: 8 }, { l: 1140, w: 1140, qty: 4 }];
  const p = { ...base.pallet, qty: 6, alternatives };
  const types = [p, ...alternatives];
  const layouts = deckLayouts({ ...base, pallet: p });
  assert.ok(layouts.some(row => row.length === 18));
  types.forEach((_, i) => assert.ok(layouts.some(row => row.every(s => s.typeIndex === i))));
  for (const row of layouts) {
    const stock = types.map(t => t.qty);
    row.forEach((s, i) => {
      const t = types[s.typeIndex];
      assert.ok(--stock[s.typeIndex] >= 0);
      assert.deepEqual([s.l, s.w], s.rotated ? [t.w, t.l] : [t.l, t.w]);
      assert.ok(s.x >= 0 && s.x + s.l <= base.container.l && s.y >= 0 && s.y + s.w <= base.container.w);
      for (const b of row.slice(0, i)) {
        assert.ok(s.x >= b.x + b.l + p.gap || s.y >= b.y + b.w + p.gap || b.y >= s.y + s.w + p.gap);
      }
    });
  }
  const restricted = deckLayouts({ pallet: { ...p, forkEntry: 'short', qty: 0 },
    container: { ...base.container, doorWidthMm: 950 } });
  assert.ok(restricted.length && restricted.flat().every(s => s.typeIndex === 1 && s.w === 800));
});

test('同一条通道用附托补足主托库存，第二柜只能继续用剩余附托', async () => {
  const input = {
    mode: 'pallet',
    products: [{ l: 100, w: 100, h: 100, kg: 1, q: 10, sku: 'A' }],
    container: { l: 450, w: 100, h: 200, kg: 1000, quantity: 2 },
    pallet: { l: 100, w: 100, heightMm: 20, maxH: 120, qty: 1, gap: 50,
      alternatives: [{ l: 300, w: 100, qty: 2 }] },
  };
  const result = await solvePlan(input, { maxAttempts: 5 });
  assert.equal(result.audit.valid, true);
  assert.deepEqual(result.loadedByProduct, [7]);
  const first = result.palletPlacements.filter(d => d.containerIndex === 0);
  assert.deepEqual(first.map(d => d.palletTypeIndex).sort(), [0, 1]);
  assert.equal(result.palletPlacements.find(d => d.containerIndex === 1).palletTypeIndex, 1);
});

function sample() {
  const input = {
    mode: 'pallet',
    container: { l: 360, w: 120, h: 240, kg: 100, quantity: 2 },
    pallet: { l: 120, w: 120, qty: 1, gap: 50, maxH: 220, heightMm: 20, edgeMm: 10,
      alternatives: [{ l: 120, w: 190, qty: 2 }] },
    products: [
      { sku: 'A', q: 5, l: 85, w: 100, h: 100, kg: 2, maxTopKg: 2, maxLayers: 2 },
      { sku: 'B', q: 2, l: 170, w: 100, h: 100, kg: 4 },
    ],
  };
  const result = { placements: [], palletPlacements: [], warnings: [], unloaded: [], metrics: { containerDiagnostics: [] } };
  for (const [containerIndex, x, palletTypeIndex] of [[0, 0, 0], [0, 170, 1], [1, 0, 1]]) {
    const id = 'p' + result.palletPlacements.length;
    result.palletPlacements.push({ id, containerIndex, x, y: 0, z: 0, palletTypeIndex,
      lengthMm: palletTypeIndex ? 190 : 120, widthMm: 120, heightMm: 20 });
    const box = (productIndex, dx, z) => result.placements.push({
      palletId: id, containerIndex, productIndex, x: x + 10 + dx, y: 10, z,
      orientation: { code: 'LWH', lengthMm: input.products[productIndex].l, widthMm: 100, heightMm: 100 },
    });
    box(0, 0, 20);
    if (palletTypeIndex) {
      box(0, 85, 20);
      box(1, 0, 120);
    }
  }
  return { input, result };
}

test('附托跨柜库存与主托分开扣减，错误规格及跨列箱的载荷、层数、留边都可拦截', () => {
  const rejects = (code, change) => {
    const { input, result } = sample();
    change(input, result);
    const audit = validateResult(input, result);
    assert.ok(audit.errors.some(e => e.code === code), JSON.stringify(audit.errors));
  };
  rejects('PALLET_TYPE', (_, r) => delete r.palletPlacements[1].palletTypeIndex);
  rejects('PALLET_TYPE', (_, r) => r.palletPlacements[1].palletTypeIndex = 2);
  rejects('PALLET_DIMENSIONS', (_, r) => r.palletPlacements[1].palletTypeIndex = 0);
  rejects('PALLET_QUANTITY', i => { i.pallet.qty = 2; i.pallet.alternatives[0].qty = 1; });
  rejects('PALLET_EDGE', i => i.pallet.edgeMm++);
  rejects('TOP_LOAD', i => i.products[0].maxTopKg = 1.99);
  rejects('STACK_LAYERS', i => i.products[0].maxLayers = 1);
  rejects('INSUFFICIENT_SUPPORT', (_, r) => r.placements[3].x++);
});

test('作业单标注主附托库存并分层绘制跨列箱，图号可在两柜间复用', () => {
  const { input, result } = sample();
  result.audit = validateResult(input, result);
  result.operations = diagnoseOperations(input, result);
  result.loadingSteps = result.operations.loadingSteps;
  assert.equal(result.audit.valid, true, JSON.stringify(result.audit.errors));
  assert.equal(result.operations.valid, true, JSON.stringify(result.operations.errors));
  const guide = buildPalletGuide(input, result);
  const pattern = guide.patterns.find(p => p.typeIndex === 1);
  assert.equal(pattern.uses, 2);
  assert.deepEqual(pattern.layers.get(0).map(c => c.id), [1, 2]);
  assert.deepEqual(pattern.layers.get(100).map(c => c.id), [3]);
  const html = palletPrintHtml(guide);
  assert.match(html, /附托 1 · 120 × 190 mm · 2 \/ 2 托/);
  assert.match(html, /附托 1 190 × 120 mm · 短边朝门/);
  assert.match(html, /箱底距托面 100 mm/);
});
