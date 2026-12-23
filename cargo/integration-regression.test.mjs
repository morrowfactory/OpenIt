import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

test('all inline planner scripts parse', () => {
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (!match[1].includes('src=')) new Script(match[2]);
  }
});

test('browser separates pallet deck thickness from loaded height', () => {
  assert.match(html, /\.\.\.palletSafetyFromForm\(\),maxH:/);
  const builder = html.slice(html.indexOf('function cargoInputFromForm'), html.indexOf('function acceptCargoResult'));
  assert.doesNotMatch(builder, /h:\+document\.getElementById\('palletH'\)/);
});

test('unknown top-load capacity stays blank when restoring legacy snapshots', () => {
  assert.match(html, /products=snapshot\.products\.map\(product=>\(\{group:1,stackable:true,maxLayers:99,maxTopKg:null/);
});

test('conservative mode affects the plan without overwriting shared dimensions or permissions', () => {
  const fields = { container:'40HQ', containerQty:1, looseCargoMaxGap:50, optimizationGoal:'proportional',
    palletL:1200, palletW:1000, palletH:1800, palletThickness:144, palletQty:20, palletGap:50,
    palletEdgeMm:4, palletToleranceMm:2, palletForkEntry:'short', palletAllowStack:true,
    palletMaxTopKg:162.5, palletConservative:true };
  const document = { getElementById: id => ({ value:String(fields[id] ?? ''), validity:{} }) };
  const products = [{ l:520, w:380, h:310, side:true }];
  const functions = html.slice(html.indexOf('const capacities='), html.indexOf('function acceptCargoResult'))
    + html.slice(html.indexOf('function cargoSnapshotFromForm'), html.indexOf('function showCargoSnapshotLink'));
  const { input, snapshot } = new Script(functions + '\n({ input:cargoInputFromForm, snapshot:cargoSnapshotFromForm })')
    .runInNewContext({ document, products, mode:'pallet', window:{} });
  const result = input(), saved = snapshot();
  assert.equal(result.optimizationGoal, 'proportional');
  assert.equal(result.pallet.forkEntry, 'short');
  assert.equal(result.pallet.maxTopKg, 162.5);
  assert.equal(result.pallet.toleranceMm, 2);
  assert.equal(result.products[0].l, 520);
  assert.equal(result.products[0].side, false);
  assert.equal(result.pallet.edgeMm, 10);
  assert.equal(result.pallet.allowStack, false);
  assert.equal(saved.products[0].side, true);
  assert.equal(saved.pallet.edgeMm, 4);
  assert.equal(saved.pallet.allowStack, true);
  assert.equal(saved.pallet.conservative, true);
  fields.palletEdgeMm = 15;
  assert.equal(input().pallet.edgeMm, 15);
  fields.palletEdgeMm = 500;
  assert.throws(input, /留空/);
});

test('viewer bundle no longer contains an obsolete second packing algorithm', () => {
  const source = readFileSync(new URL('./assets/index-D5jndoPs.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /window\.cargoSolver|const gl =/);
  assert.match(source, /window\.cargoViewer/);
});

test('async calculation freezes inputs and saves its captured configuration', () => {
  assert.match(html, /locked\.forEach\(\(\[element\]\)=>element\.disabled=true\)/);
  assert.match(html, /persistCargoSnapshot\(\{\.\.\.snapshot,result:window\.latestCargoAudit\}\)/);
  assert.match(html, /runCargoPlan\(input/);
  assert.doesNotMatch(html, /await solvePlan\(input\)/);
});
