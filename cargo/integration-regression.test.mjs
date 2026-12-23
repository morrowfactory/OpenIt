import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Script } from 'node:vm';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const stockValidation = html.slice(html.indexOf('const capacities='), html.indexOf('function palletSafetyFromForm'));
const linkCodec = html.slice(html.indexOf('const linkGoals='), html.indexOf('function applyCargoSnapshot'));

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
  assert.match(html, /const defaultSafety=\{group:1,stackable:true,maxLayers:99,maxTopKg:null,canTopOff:true,canSupportTopOff:true/);
  assert.match(html, /products=snapshot\.products\.map\(product=>\(\{\.\.\.defaultSafety,\.\.\.product\}\)\)/);
});

test('柜内补装只在托盘模式开启后生效，与叠托互斥并校验净空、层数和补箱单重',()=>{
  const fields={container:'40HQ',palletThickness:144,palletAllowStack:false,topOffEnabled:false,
    topOffClearanceMm:200,topOffMaxBoxKg:10,topOffMaxLayers:0,topOffMixed:true};
  const document={getElementById:id=>({value:String(fields[id]??''),checked:fields[id]===true,validity:{}})};
  const source=html.slice(html.indexOf('const capacities='),html.indexOf('function validateInputs'));
  const get=mode=>new Script(source+'\npalletSafetyFromForm()').runInNewContext({document,mode}).topOff;
  assert.equal(get('pallet'),undefined);
  fields.topOffEnabled=true;
  assert.equal(get('loose'),undefined);
  assert.deepEqual(structuredClone(get('pallet')),{enabled:true,clearanceMm:200,maxBoxKg:10,maxLayers:0,mixed:true});
  for(const [id,bad] of Object.entries({topOffClearanceMm:['',-1,0.5,2698,5001],topOffMaxLayers:['',-1,1.1,100],
    topOffMaxBoxKg:['',0,100001],palletAllowStack:[true]})){
    const old=fields[id];
    for(const value of bad){
      fields[id]=value;
      assert.throws(()=>get('pallet'),/预留|层数|单重|超出|叠放/);
    }
    fields[id]=old;
  }
  Object.assign(fields,{topOffMixed:false,topOffClearanceMm:0,topOffMaxLayers:99,topOffMaxBoxKg:8.35});
  assert.deepEqual(structuredClone(get('pallet')),{enabled:true,clearanceMm:0,maxBoxKg:8.35,maxLayers:99,mixed:false});
});

test('含 100 款补装权限的短链可通过旧服务，保留原告警和目标并拒绝无效补装记录',()=>{
  const {save,restore}=new Script(stockValidation+linkCodec+'\n({save:snapshotForTransport,restore:restorePalletLink})').runInNewContext({});
  const topOff={enabled:true,clearanceMm:200,maxBoxKg:9.5,maxLayers:0,mixed:false};
  const products=Array.from({length:100},(_,i)=>({sku:'P'+i,canTopOff:!!(i&1),canSupportTopOff:!!(i&2)}));
  for(const goal of ['complete-order','balanced-volume']){
    const original={mode:'pallet',optimizationGoal:goal,containerType:'40HQ',products,
      pallet:{l:1200,w:1000,qty:20,topOff,edgeMm:0,toleranceMm:0,allowStack:false,conservative:false,forkEntry:'both',maxTopKg:null},
      result:{search:{strategy:'pallet-topoff-joint'},warnings:['待复核']}};
    const stored=structuredClone(save(original));
    assert.equal(stored.pallet.topOff,undefined);
    assert.equal(stored.products[0].canTopOff,undefined);
    assert.equal(original.result.warnings.length,1);
    const metadata=stored.result.warnings.at(-1);
    assert.equal(metadata,'@topoff/1:200,9.5,0,0,'+'0123'.repeat(25));
    for(const bad of ['@topoff/2:',metadata+'1',metadata.slice(0,-1),metadata.replace('200','2698'),
      metadata.replace('9.5','0'),metadata.replace('0,0,','100,0,'),metadata.replace('0,0,','0,2,'),
      metadata.replace('0123','0124'),metadata+',0']){
      const invalid=structuredClone(stored);
      invalid.result.warnings[1]=bad;
      assert.throws(()=>restore(invalid),/补装条件无效/);
    }
    const duplicate=structuredClone(stored);
    duplicate.result.warnings.push(metadata);
    assert.throws(()=>restore(duplicate),/补装条件无效/);
    restore(stored);
    assert.deepEqual(structuredClone(stored),original);
  }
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
  fields.palletEdgeMm = 4;
  assert.equal(input().pallet.alternatives,undefined);
  fields.palletAlt1L=1000;
  assert.throws(input,/附托 1.*长和宽/);
  fields.palletAlt1W=1200;
  fields.palletAlt1Qty=2;
  assert.throws(input,/重复/);
  fields.palletAlt1W=20;
  assert.throws(input,/留空/);
  fields.palletAlt1W=800;
  fields.palletAlt1Qty=2.5;
  assert.throws(input,/库存/);
  fields.palletAlt1Qty=3;
  fields.palletAlt2L=800;
  fields.palletAlt2W=1000;
  fields.palletAlt2Qty=1;
  assert.throws(input,/重复/);
  fields.palletAlt2W=1200;
  const stock=[{l:1000,w:800,qty:3},{l:800,w:1200,qty:1}];
  for(const f of [input,snapshot])assert.deepEqual(structuredClone(f().pallet.alternatives),stock);
});

test('viewer bundle no longer contains an obsolete second packing algorithm', () => {
  const source = readFileSync(new URL('./assets/index-D5jndoPs.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /window\.cargoSolver|const gl =/);
  assert.match(source, /window\.cargoViewer/);
});

test('旧服务只凭短网址 s 恢复全部托盘条件，拒绝非法策略后缀', async () => {
  const script = stockValidation + linkCodec;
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
  for(const bad of ['', '1123|p=1123','1000','2123','1923','1133','1124','1123_500','1123_0_10001','1123_0_0_100001','1123_0_0_NaN',
    '1123~','1123~00000000000','1123~zzzzzzzzzzz','1123~000a000b001','1123~'+'00xc00m8001'.repeat(3)]) {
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
  for(const goal of ['max-volume','balanced-volume','min-pallets','door-space']){
    const input={...snapshot,optimizationGoal:goal,pallet:{...snapshot.pallet,
      alternatives:[{l:1200,w:800,qty:6},{l:50000,w:50000,qty:10000}]}};
    await save(input);
    assert.equal(new URL(window.location.href).search,'?s=abcdefghijkl');
    assert.match(stored.result.search.strategy,/\|p=1[5-8]23_4_2_162\.5~[0-9a-z]{22}$/);
    restore(stored);
    assert.deepEqual(structuredClone(stored),input);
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

test('附托库存和超长小数承重均可在 80 字符内无损往返，不能伪造重复规格或超限库存', () => {
  const { save, restore }=new Script(stockValidation+linkCodec+'\n({save:snapshotForTransport,restore:restorePalletLink})')
    .runInNewContext({});
  const snapshot={mode:'pallet',optimizationGoal:'balanced-volume',
    pallet:{l:30000,w:24000,edgeMm:10000,toleranceMm:10000,forkEntry:'both',maxTopKg:0.0000012345678901234567,
      allowStack:false,conservative:false,alternatives:[{l:24000,w:32000,qty:1},{l:24000,w:35000,qty:2}]},
    result:{search:{strategy:'pallet-balanced-volume'}}};
  const stored=structuredClone(save(snapshot));
  assert.ok(stored.result.search.strategy.length<=80);
  stored.pallet={l:30000,w:24000};
  restore(stored);
  assert.deepEqual(structuredClone(stored),snapshot);
  const single={...snapshot,optimizationGoal:'complete-order',pallet:{l:1200,w:1000,alternatives:[{l:1200,w:800,qty:1}]}};
  const compact=structuredClone(save(single));
  assert.match(compact.result.search.strategy,/\|p=1000~[0-9a-z]{11}$/);
  delete compact.pallet.alternatives;
  restore(compact);
  assert.deepEqual(structuredClone(compact.pallet.alternatives),single.pallet.alternatives);
  for(const bad of [{l:1000,w:1200,qty:1},{l:1200,w:800,qty:10001},{l:1200,w:50001,qty:1}]){
    const encoded=save({...single,pallet:{...single.pallet,alternatives:[bad]}});
    delete encoded.pallet.alternatives;
    assert.throws(()=>restore(encoded),/托盘参数无效/);
  }
});

test('async calculation freezes inputs and saves its captured configuration', () => {
  assert.match(html, /locked\.forEach\(\(\[element\]\)=>element\.disabled=true\)/);
  assert.match(html, /persistCargoSnapshot\(\{\.\.\.snapshot,result:window\.latestCargoAudit\}\)/);
  assert.match(html, /runCargoPlan\(input/);
  assert.doesNotMatch(html, /await solvePlan\(input\)/);
});
