import assert from 'node:assert/strict';
import test from 'node:test';
import { validateResult } from './solver/validation.js';
import { diagnoseOperations } from './solver/operations.js';

// Two adjacent 10 kg boxes support one 20 kg upper pallet (2 kg deck + 18 kg).
function stack() {
  const input = {
    mode: 'pallet',
    products: [
      { sku: 'A', l: 100, w: 100, h: 100, q: 2, kg: 10, stackable: true, maxLayers: 2, maxTopKg: 10 },
      { sku: 'B', l: 200, w: 100, h: 100, q: 1, kg: 18 },
    ],
    container: { l: 500, w: 200, h: 600, kg: 42, quantity: 1, doorWidthMm: 100, doorHeightMm: 240 },
    pallet: { l: 200, w: 100, heightMm: 20, maxH: 120, qty: 2, gap: 50, emptyWeightKg: 2, maxLoadKg: 40,
      allowStack: true, maxTopKg: 20, forkEntry: 'short' },
  };
  const result = {
    palletPlacements: [120, 0].map(z => ({ id: 'p' + z, containerIndex: 0, x: 0, y: 0, z,
      lengthMm: 200, widthMm: 100, heightMm: 20, totalHeightMm: 120, totalWeightG: z ? 20000 : 22000 })),
    placements: [[1, 0, 140], [0, 0, 20], [0, 100, 20]].map(([productIndex, x, z]) => ({
      productIndex, containerIndex: 0, palletId: 'p' + (z - 20), x, y: 0, z,
      orientation: { lengthMm: input.products[productIndex].l, widthMm: 100, heightMm: 100 },
    })),
  };
  return { input, result };
}

function rejects(code, mutate, check = validateResult) {
  const { input, result } = stack();
  mutate(input, result);
  const audit = check(input, result);
  assert.ok(audit.errors.some(error => error.code === code), code + ' ' + JSON.stringify(audit.errors));
}

test('整托分层归属不依赖数组顺序，每柜按先下后上装入，自重和顶载传至地板', () => {
  const { input, result } = stack();
  const audit = validateResult(input, result);
  assert.equal(audit.valid, true, JSON.stringify(audit.errors));
  assert.equal(audit.minimumSupportRatio, 1);
  const ops = diagnoseOperations(input, result);
  assert.equal(ops.valid, true, JSON.stringify(ops.errors));
  assert.deepEqual(ops.loadingSteps.map(s => [s.palletId, s.placementIndices, s.heightMm]), [['p0', [1, 2], 120], ['p120', [0], 120]]);
  assert.equal(ops.containerDiagnostics[0].peakFloorLoadKgM2, 2100);
  rejects('FLOOR_LOAD', i => i.container.maxFloorLoadKgM2 = 2099, diagnoseOperations);
  rejects('PALLET_DOOR', i => { delete i.container.doorWidthMm; i.container.doorHeightMm = 239; }, diagnoseOperations);
  rejects('PALLET_DOOR', i => { delete i.container.doorHeightMm; i.container.doorWidthMm = 99; }, diagnoseOperations);
});

test('叠托必须显式启用，承重和自重取自输入，逐箱校验实际分配重量及跨托层数', () => {
  rejects('PALLET_NOT_ON_FLOOR', i => delete i.pallet.allowStack);
  for (const key of ['maxTopKg', 'maxLoadKg', 'emptyWeightKg']) rejects('PALLET_STACK_LIMITS', i => i.pallet[key] = null);
  rejects('PALLET_STACK_RATING', i => i.products[0].maxTopKg = null);
  rejects('PALLET_STACK_LOAD', i => i.pallet.maxTopKg = 19.9999);
  rejects('PALLET_LOAD', i => i.pallet.maxLoadKg = 39.9999);
  rejects('TOP_LOAD', i => i.products[0].maxTopKg = 9.9999);
  rejects('STACK_LAYERS', i => i.products[0].maxLayers = 1);
  rejects('NOT_STACKABLE', i => i.products[0].stackable = false);
  rejects('PALLET_WEIGHT_MISMATCH', (_, r) => r.palletPlacements[0].totalWeightG = 19999.6);
  rejects('PALLET_STACK_GROUP', i => { i.priorityGroupMode = 'allow-stacking'; i.products[1].group = 2; });
});

test('叠托必须同位、至多两层并完整支撑，不接受伪造托号和错层', () => {
  rejects('PALLET_STACK_ALIGNMENT', (_, r) => r.palletPlacements[0].x = 1);
  rejects('PALLET_STACK_ALIGNMENT', (i, r) => {
    i.pallet.qty = 3;
    r.palletPlacements.push({ ...r.palletPlacements[0], id: 'p240', z: 240 });
  });
  rejects('INSUFFICIENT_SUPPORT', (_, r) => r.placements.pop());
  rejects('INSUFFICIENT_SUPPORT', (_, r) => r.palletPlacements[0].z = 121);
  rejects('PALLET_MEMBERSHIP', (_, r) => r.placements[0].palletId = 'p0');
  rejects('PALLET_FORK_ENTRY', i => i.pallet.forkEntry = 'long');
  rejects('PALLET_EDGE', i => i.pallet.edgeMm = 1);
});

test('逐托场景不得漏托、挪位或改变箱子归属', () => {
  const { input, result } = stack();
  result.sceneItems = [...result.placements.map(b => ({ ...b, kind: 'cargo' })),
    ...result.palletPlacements.map(p => ({ ...p, kind: 'pallet' }))];
  assert.equal(validateResult(input, result).valid, true);
  result.sceneItems[0].palletId = 'p0';
  result.sceneItems[3].x = 1;
  result.sceneItems.pop();
  const { errors } = validateResult(input, result);
  assert.equal(errors.filter(e => e.code === 'SCENE_PLACEMENT_MISMATCH').length, 2);
  assert.ok(errors.some(e => e.code === 'SCENE_COUNT_MISMATCH'));
});

test('用户启用叠托时明确说明未满足的先决条件', () => {
  const { input } = stack();
  input.pallet.edgeMm = 10;
  input.pallet.maxTopKg = null;
  const audit = validateResult(input, { placements: [], palletPlacements: [] });
  assert.equal(audit.valid, true);
  assert.ok(audit.warnings.some(s => s.includes('留边')));
  assert.ok(audit.warnings.some(s => s.includes('整托顶部承重')));
});

test('留边按四周实际坐标校验，整层数量按扣除留边后的可用尺寸计算', () => {
  const { input, result } = stack();
  result.palletPlacements.shift();
  result.placements.shift();
  Object.assign(input.pallet, { l: 300, w: 200, edgeMm: 50, allowLooseCargo: false });
  Object.assign(result.palletPlacements[0], { lengthMm: 300, widthMm: 200 });
  for (const b of result.placements) { b.x += 50; b.y += 50; }
  assert.equal(validateResult(input, result).valid, true);
  for (const [index, axis, delta] of [[0, 'x', -1], [1, 'x', 1], [0, 'y', -1], [1, 'y', 1]]) {
    result.placements[index][axis] += delta;
    assert.ok(validateResult(input, result).errors.some(e => e.code === 'PALLET_EDGE'));
    result.placements[index][axis] -= delta;
  }
  input.pallet.edgeMm = 0;
  assert.ok(validateResult(input, result).errors.some(e => e.code === 'PALLET_INCOMPLETE_LAYER'));
  Object.assign(input.pallet, { allowLooseCargo: true, packingMode: 'single-sku' });
  input.products.push({ ...input.products[0], sku: 'C' });
  result.placements[0].productIndex = 2;
  assert.ok(validateResult(input, result).errors.some(e => e.code === 'PALLET_MIXED'));
});
