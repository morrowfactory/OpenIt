import assert from 'node:assert/strict';
import test from 'node:test';
import { loadingStepsCsv, sceneAtLoadingStep } from './solver/export.js?v=pallet-3';
import { buildPalletGuide, palletPrintHtml } from './solver/pallet-guide.js?v=pallet-3';
import { measurePalletSpace } from './solver/pallet-space.js?v=pallet-3';

// Two identical preloads can have entirely different top-offs. Deliberately
// separate placement order from loading order, including across cabinets.
function sample() {
  const input = {
    mode: 'pallet', container: { l: 550, w: 200, h: 450, quantity: 2, code: 'TEST', doorHeightMm: 200 },
    products: [
      { sku: 'A', name: '基础', kg: 5, q: 3, l: 200, w: 100, h: 100 },
      { sku: '=B<abc>', name: '补装', kg: 3, q: 3, l: 98, w: 98, h: 98 },
    ],
    pallet: { l: 200, w: 100, maxH: 180, heightMm: 20, gap: 50,
      topOff: { enabled: true, clearanceMm: 100, mixed: true } },
  };
  const palletPlacements = [[1,0],[0,250],[0,0]].map(([containerIndex,x],i) => ({
    id: 'P' + i, x, y: 50, z: 0, containerIndex, lengthMm: 200, widthMm: 100, heightMm: 20, totalHeightMm: 120,
  }));
  const placements = [], loadingSteps = [];
  function batch(index, sequence, extra) {
    const d = palletPlacements[index];
    const common = { palletId: d.id, priorityGroup: 1, containerIndex: d.containerIndex };
    function box(x, z, topOff) {
      const lengthMm = topOff ? 100 : 200;
      return placements.push({ ...common, topOff, x: d.x + x, y: d.y, z, productIndex: +topOff,
        orientation: { code: 'LWH', lengthMm, widthMm: 100, heightMm: 100 } }) - 1;
    }
    const extras = Array.from({ length: extra }, (_, i) => box(100, 120 + i * 100, true));
    loadingSteps.push({ ...d, ...common, sequence, kind: 'pallet', heightMm: d.totalHeightMm,
      placementIndices: [box(0,20,false)], cartonCount: 1 });
    for (const i of extras) {
      const b = placements[i];
      loadingSteps.push({ ...common, sequence: ++sequence, kind: 'cargo', topOff: true, productIndex: 1,
        placementIndices: [i], cartonCount: 1, x: b.x, y: b.y, z: b.z, lengthMm: 100, widthMm: 100,
        heightMm: 100, carryZMm: b.z + 30 });
    }
  }
  batch(2,1,2);
  batch(1,4,0);
  batch(0,1,1);
  const sceneItems = [...palletPlacements.map(d => ({ ...d, kind: 'pallet' })),
    ...placements.map(b => ({ ...b, kind: 'cargo' }))];
  const result = { placements, palletPlacements, sceneItems, loadingSteps, audit: { valid: true, warnings: [] },
    operations: { valid: true, warnings: [] }, unloaded: [], warnings: [], metrics: { containerDiagnostics: [] } };
  return { input, result };
}

test('补装步骤单独编号，基础码法可复用，打印按托号列出补箱坐标与装卸顺序', () => {
  const { input, result } = sample();
  const guide = buildPalletGuide(input, result);
  assert.equal(guide.patterns.length, 1);
  assert.equal(guide.patterns[0].uses, 3);
  assert.deepEqual(guide.cabinets.get(0).map(s => [s.palletNumber,s.sequence,s.extras.length]), [[1,1,2],[2,4,0]]);
  assert.deepEqual(guide.byId.get('P2').extras.map(b => [b.id,b.x,b.y,b.z]), [[2,100,0,100],[3,100,0,200]]);
  const report = palletPrintHtml(guide);
  assert.match(report, /2 柜 · 3 托 · 已装 6 箱/);
  assert.match(report, /柜 1 · 2 托 · 整托 2 箱 \+ 补装 2 箱 = 4 箱/);
  assert.match(report, /柜 2 · 1 托 · 整托 1 箱 \+ 补装 1 箱 = 2 箱/);
  assert.match(report, /补后含托高 320 mm · 合计货重 11 kg · 距柜顶 130 mm/);
  assert.match(report, /装 2 \/ 卸 3/);
  assert.match(report, /装 4 \/ 卸 1/);
  assert.match(report, /现场核实/);
  assert.match(report, /100, 0, 200/);
  assert.doesNotMatch(report, /<abc>/);
  assert.equal(result.loadingSteps[0].extras, undefined);
});

test('CSV 关联所属托、补装与逆序卸货，步骤回放不提前显示补装箱', () => {
  const { input, result } = sample();
  const csv = loadingStepsCsv(input, result);
  assert.equal(csv.match(/"柜内补装"/g).length, 3);
  assert.match(csv, /"1","2","柜内补装","'=B<abc>".*"1","P2","3","150"/);
  assert.match(csv, /"1","4","整托","P1".*"2","P1","1",""/);
  assert.match(csv, /"1","2","2","2","4"/);
  assert.match(csv, /"2","1","1","1","2"/);
  for (const [step, counts] of [[1,[1,1,0]],[2,[1,1,1]],[3,[1,1,2]],[4,[2,2,2]]]) {
    const visible = sceneAtLoadingStep(result,0,step).filter(b => b.containerIndex === 0);
    assert.deepEqual([visible.filter(b => b.kind === 'pallet').length,
      visible.filter(b => b.kind === 'cargo' && !b.topOff).length, visible.filter(b => b.topOff).length], counts);
  }
});

test('跨越整托限高的补箱与顶部预留、实际余隙分开计量，两柜空间均守恒', () => {
  const { input, result } = sample();
  for (const [ci,n,extra] of [[null,3,3],[0,2,2],[1,1,1]]) {
    const data = measurePalletSpace(input,result,ci);
    assert.equal(data.baseCount, n);
    assert.equal(data.topOffCount, extra);
    assert.equal(data.baseCargo, 200 * 100 * 100 * n);
    assert.equal(data.topOffCargo, 98 ** 3 * extra);
    assert.equal(data.volumes.reserve, 100 * 200 * 100 * n);
    assert.equal(data.capacity, 160 * 200 * 100 * n);
    assert.equal(data.tolerance, (100 ** 3 - 98 ** 3) * extra);
    assert.equal(data.cargo + data.boards + data.tolerance + Object.values(data.volumes).reduce((s,v) => s+v,0),
      data.cabinetVolume);
    for (const r of data.regions) {
      for (const b of result.placements.filter(b => b.containerIndex === r.containerIndex)) {
        const o = b.orientation;
        assert.ok(b.x >= r.x+r.l || b.x+o.lengthMm <= r.x || b.y >= r.y+r.w || b.y+o.widthMm <= r.y ||
          b.z >= r.z+r.h || b.z+o.heightMm <= r.z);
      }
    }
  }
});
