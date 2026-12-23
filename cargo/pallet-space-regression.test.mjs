import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { measurePalletSpace, renderPalletSpace } from './solver/pallet-space.js';
import { assessPlan } from './solver/engine.js';

function sample() {
  const input = {
    mode: 'pallet', products: [{ sku: 'A', l: 98, w: 98, h: 98, q: 8, kg: 1, maxTopKg: 100 }],
    container: { l: 360, w: 230, h: 500, doorWidthMm: 220, doorHeightMm: 370, kg: 1000, quantity: 3 },
    pallet: { l: 200, w: 100, maxH: 260, heightMm: 20, qty: 2, toleranceMm: 2, gap: 50,
      emptyWeightKg: 4, maxLoadKg: 100, allowStack: true, maxTopKg: 25,
      alternatives: [{ l: 150, w: 100, qty: 2 }] },
  };
  const palletPlacements = [[0, 0, 220], [1, 0, 0], [0, 250, 0], [0, 0, 0]].map(([containerIndex, x, z], i) => {
    const alt = i === 1 || i === 2;
    return { id: 'd' + i, containerIndex, x, y: 0, z, lengthMm: alt ? 100 : 200,
      widthMm: alt ? 150 : 100, heightMm: 20, rotated: alt, palletTypeIndex: +alt };
  });
  const placements = palletPlacements.flatMap(d => {
    const units = d.id === 'd3' ? [[0, 0], [0, 100], [100, 0], [100, 100]] :
      d.id === 'd1' ? [[0, 0], [0, 100]] : [[0, 0]];
    return units.map(([x, z]) => ({ productIndex: 0, palletId: d.id, containerIndex: d.containerIndex,
      x: d.x + x, y: d.y, z: d.z + 20 + z, orientation: { code: 'LWH', lengthMm: 100, widthMm: 100, heightMm: 100 } }));
  });
  const sceneItems = [...placements, ...palletPlacements].map(b => {
    const d = b.orientation ?? b;
    return { ...b, kind: b.orientation ? 'cargo' : 'pallet', originMm: b,
      dimensionsMm: { length: d.lengthMm, width: d.widthMm, height: d.heightMm } };
  });
  const result = assessPlan(input, { placements, palletPlacements, sceneItems, unloaded: [], metrics: {} });
  assert.ok(result.audit.valid, JSON.stringify(result.audit.errors));
  return { input, result };
}

function checkSpace(data, result) {
  const total = Object.values(data.volumes).reduce((sum, v) => sum + v, 0);
  assert.equal(data.cargo + data.tolerance + data.boards + data.unused + total, data.cabinetVolume);
  assert.equal(data.capacity, data.cargo + data.tolerance + data.volumes.edge + data.volumes.top);
  const occupied = result.sceneItems.map(b => ({ ...b, l: b.dimensionsMm.length, w: b.dimensionsMm.width, h: b.dimensionsMm.height }));
  for (const r of data.regions) {
    assert.ok(Math.min(r.l, r.w, r.h) > 0);
    for (const b of occupied) {
      if (b.containerIndex !== r.containerIndex) continue;
      assert.ok(b.x >= r.x + r.l || b.x + b.l <= r.x || b.y >= r.y + r.w || b.y + b.w <= r.y ||
        b.z >= r.z + r.h || b.z + b.h <= r.z, '余隙不得与箱、板或其他余隙相交');
    }
    occupied.push(r);
  }
}

test('混规格、跨柜、双层叠托的柜底覆盖、限高、公差及未用柜逐项守恒', () => {
  const { input, result } = sample(), data = measurePalletSpace(input, result);
  checkSpace(data, result);
  assert.equal(data.floorArea, 50000);
  assert.equal(data.deckArea, 70000);
  assert.equal(data.firstArea, 50000);
  assert.equal(data.capacity, 20000 * (200 + 130) + 30000 * 240);
  assert.equal(data.cargo, 8 * 98 ** 3);
  assert.equal(data.cargo / data.cabinetVolume, result.metrics.volumeRatio);
  assert.equal(data.tolerance, 8 * (100 ** 3 - 98 ** 3));
  assert.equal(data.unused, 360 * 230 * 500);
  assert.equal(data.volumes.roof, 20000 * 130 + 30000 * 240);
  assert.deepEqual(data.regions.filter(r => r.kind === 'door').map(r => r.l), [10, 260]);
  const second = measurePalletSpace(input, result, 1);
  checkSpace(second, result);
  assert.equal(second.cargo, 2 * 98 ** 3);
  assert.equal(second.unused, 0);
  assert.ok(second.regions.every(r => r.containerIndex === 1));
});

test('上层箱与底层错位时，余高仅从最上方外露面计算', () => {
  const { input, result } = sample();
  const b = result.placements.find(b => b.containerIndex === 1 && b.z === 120);
  b.y = 25;
  b.orientation.widthMm = 50;
  input.products.push({ l: 98, w: 48, h: 98 });
  b.productIndex = 1;
  const scene = result.sceneItems.find(s => s.originMm === b);
  scene.y = b.y;
  scene.dimensionsMm.width = b.orientation.widthMm;
  const data = measurePalletSpace(input, result, 1);
  checkSpace(data, result);
  assert.equal(data.volumes.edge, 100 * 50 * 240);
  assert.equal(data.volumes.top, 100 * 50 * (140 + 40));
});

test('空方案、散装及校验失败时不显示空间控件', () => {
  const { input, result } = sample();
  assert.equal(measurePalletSpace({ ...input, mode: 'loose' }, result), undefined);
  assert.equal(measurePalletSpace(input, { ...result, loadingSteps: [] }), undefined);
  assert.equal(measurePalletSpace(input, { ...result, audit: { valid: false } }), undefined);
  const host = { replaceChildren() { this.cleared = true; } };
  renderPalletSpace(host);
  assert.ok(host.hidden && host.cleared);
});

test('生产三维视图对同类色块合批后仍可按柜拾取，关闭覆盖层不删除货箱', () => {
  const source = readFileSync(new URL('./assets/index-D5jndoPs.js', import.meta.url), 'utf8');
  const viewer = runInNewContext(source.slice(0, source.indexOf('const hl = document.querySelector("#scene")')) + `
    Object.assign(Object.create(Mm.prototype), { content: new yi(), container: { w: 230 }, spaceMeshes: [],
      camera: new Oe(42, 1, .01, 200), pointer: new Lt(), raycaster: new vh(), interactive: [],
      renderer: { domElement: { getBoundingClientRect: () => ({left: 0, top: 0, width: 2, height: 2}) } } })`,
    { document: { createElement: () => ({ relList: { supports: () => true } }) } });
  const { input, result } = sample();
  const doors = measurePalletSpace(input, result).regions.filter(r => r.kind === 'door');
  viewer.addItem({ dimensionsMm: { length: 100, width: 100, height: 100 }, centerMm: { x: 150, y: 100, z: 50 },
    containerIndex: 1, color: '#4791de' });
  viewer.showPalletSpaces(doors);
  assert.equal(viewer.spaceMeshes.length, 1);
  assert.equal(viewer.spaceMeshes[0].material.depthWrite, false);
  viewer.camera.position.set(.15, .10, 2);
  viewer.camera.updateMatrixWorld();
  viewer.content.updateMatrixWorld();
  const evt = { clientX: 1, clientY: 1 };
  assert.equal(viewer.pick(evt), doors[1]);
  assert.equal(viewer.pick({ ...evt, shiftKey: true }), viewer.interactive[0]);
  viewer.showPalletSpaces();
  assert.equal(viewer.spaceMeshes.length, 0);
  assert.equal(viewer.pick(evt), viewer.interactive[0]);
});
