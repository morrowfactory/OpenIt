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

test('旧服务只凭短网址 s 恢复全部托盘条件，拒绝非法策略后缀', async () => {
  const script = html.slice(html.indexOf('const linkGoals='), html.indexOf('function applyCargoSnapshot'));
  const window = { location:{ href:'https://example.test/cargo/?s=old&p=stale' } };
  let stored;
  const { save, restore } = new Script(script + '\n({save:persistCargoSnapshot,restore:restorePalletLink})')
    .runInNewContext({ URL, window, document:{getElementById:()=>({})}, showCargoSnapshotLink(){},
      history:{replaceState:(_, __, url)=>window.location.href=url.href},
      fetch:async (_, request)=>{
        stored=JSON.parse(request.body);
        const { l,w }=stored.pallet;
        stored.pallet={l,w}; // 模拟旧服务仅保存已有托盘字段
        return {ok:true,json:async()=>({id:'abcdefghijkl'})};
      } });
  const snapshot={mode:'pallet',optimizationGoal:'proportional',
    pallet:{l:1200,w:1000,edgeMm:4,toleranceMm:2,forkEntry:'long',maxTopKg:162.5,allowStack:true,conservative:true},
    result:{search:{strategy:'pallet-proportional'}}};
  await save(snapshot);
  assert.equal(stored.optimizationGoal,'complete-order');
  assert.equal(snapshot.optimizationGoal,'proportional');
  assert.equal(new URL(window.location.href).search,'?s=abcdefghijkl');
  assert.equal(stored.result.search.strategy,'pallet-proportional|p=1123_4_2_162.5');
  for(const bad of ['', '1123|p=1123','1000','2123','1523','1133','1124','1123_500','1123_0_10001','1123_0_0_100001','1123_0_0_NaN']) {
    const unsafe=structuredClone(stored);
    unsafe.result.search.strategy='pallet-proportional|p='+bad;
    assert.throws(()=>restore(unsafe),/托盘参数无效/);
  }
  restore(stored);
  assert.deepEqual(stored,snapshot);
  for(const goal of ['complete-order','max-count','group-sku','min-mixed']){
    const input={...snapshot,optimizationGoal:goal,pallet:{...snapshot.pallet,maxTopKg:0}};
    await save(input);
    restore(stored);
    assert.deepEqual(stored,input);
  }
  await save({...snapshot,pallet:{l:1200,w:1000},optimizationGoal:'complete-order'});
  assert.equal(new URL(window.location.href).search,'?s=abcdefghijkl');
  assert.equal(stored.result.search.strategy,snapshot.result.search.strategy);
  assert.doesNotThrow(()=>restore(stored));
  const legacy={...snapshot,optimizationGoal:'volume',result:null};
  const original=structuredClone(legacy);
  restore(legacy);
  assert.deepEqual(legacy,original);
  await save(snapshot);
  await save({...snapshot,mode:'loose',optimizationGoal:'volume'});
  assert.equal(new URL(window.location.href).search,'?s=abcdefghijkl');
  assert.equal(stored.optimizationGoal,'volume');
});

test('async calculation freezes inputs and saves its captured configuration', () => {
  assert.match(html, /locked\.forEach\(\(\[element\]\)=>element\.disabled=true\)/);
  assert.match(html, /persistCargoSnapshot\(\{\.\.\.snapshot,result:window\.latestCargoAudit\}\)/);
  assert.match(html, /runCargoPlan\(input/);
  assert.doesNotMatch(html, /await solvePlan\(input\)/);
});
