import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPalletGuide, palletPrintHtml } from './solver/pallet-guide.js';
import { diagnoseOperations } from './solver/operations.js';
import { validateResult } from './solver/validation.js';

// Two cabinets, a mixed pair of columns on two identical decks and a single
// upper deck. Deliberately do not supply boxes or decks in loading order.
function sample() {
  const input = {
    mode: 'pallet',
    products: [4, 4, 1].map((q, i) => ({
      q, sku: i === 2 ? 'B' : 'same', name: '<script>alert(1)</script>', color: '"><script>',
      l: 100, w: 100, h: 100, kg: 2.0004, maxTopKg: 30,
    })),
    container: { l: 200, w: 100, h: 400, kg: 1000, quantity: 2, code: 'TEST' },
    pallet: { l: 200, w: 100, maxH: 230, heightMm: 20, qty: 3,
      emptyWeightKg: 4, maxLoadKg: 100, allowStack: true, maxTopKg: 25 },
  };
  const palletPlacements = [[0, 220], [1, 0], [0, 0]].map(([containerIndex, z], i) => ({
    id: 'deck-' + i, containerIndex, x: 0, y: 0, z, lengthMm: 200, widthMm: 100, heightMm: 20,
  }));
  const placements = palletPlacements.flatMap(p =>
    (p.z ? [[2, 0, 0]] : [[0, 0, 100], [1, 100, 100], [1, 100, 0], [0, 0, 0]])
      .map(([productIndex, x, dz]) => ({
        productIndex, x, y: 0, z: p.z + 20 + dz, containerIndex: p.containerIndex, palletId: p.id,
        orientation: { code: 'LWH', lengthMm: 100, widthMm: 100, heightMm: 100 },
      })));
  const result = { palletPlacements, placements, unloaded: [], warnings: [], metrics: { containerDiagnostics: [] } };
  result.audit = validateResult(input, result);
  result.operations = diagnoseOperations(input, result);
  assert.ok(result.audit.valid, JSON.stringify(result.audit.errors));
  assert.ok(result.operations.valid, JSON.stringify(result.operations.errors));
  result.loadingSteps = result.operations.loadingSteps;
  return { input, result };
}

test('逐托指导按真实装入顺序复用相同码法，保留上托、尾数、精确货重和重复产品行', () => {
  const { input, result } = sample();
  const guide = buildPalletGuide(input, result);
  assert.equal(guide.patterns.length, 2);
  assert.deepEqual(guide.cabinets.get(0).map(s => s.palletId), ['deck-2', 'deck-0']);
  const [mixed, tail] = guide.patterns;
  assert.equal(mixed.uses, 2);
  assert.deepEqual([...mixed.counts], [[0, 2], [1, 2]]);
  assert.deepEqual([...mixed.layers.keys()], [0, 100]);
  assert.deepEqual(mixed.columns.map(c => [c.x, c.n]), [[0, 2], [100, 2]]);
  assert.deepEqual(tail.columns.map(c => [c.product, c.z, c.n]), [[2, 0, 1]]);
  const print = palletPrintHtml(guide);
  assert.match(print, /2 柜 · 3 托 · 已装 9 箱/);
  assert.match(print, /柜头 · 上托/);
  assert.match(print, /装 1 \/ 卸 2/);
  assert.match(print, /货重 8\.0016 kg · 含托 12\.0016 kg/);
  assert.match(print, /含托高 220 mm · 距限高 10 mm/);
  assert.match(print, /箱底距托面 0、100 mm/);
  assert.doesNotMatch(print, /<script>/);
});

test('无可执行方案时不提供作业单，余货及校验信息作为纯文本输出', () => {
  const { input, result } = sample();
  assert.equal(buildPalletGuide(input, { ...result, loadingSteps: [] }), undefined);
  assert.equal(buildPalletGuide(input, { ...result, operations: { valid: false } }), undefined);
  assert.equal(buildPalletGuide(input, { ...result, audit: { valid: false } }), undefined);
  assert.equal(buildPalletGuide({ mode: 'loose' }, result), undefined);
  result.unloaded.push({ productIndex: 2, remaining: 3, reason: '<img src=x>' });
  result.warnings = ['<script>'];
  const report = palletPrintHtml(buildPalletGuide(input, result));
  assert.match(report, /B · 余 3 箱 · &lt;img src=x&gt;/);
  assert.doesNotMatch(report, /<img|<script/);
});
