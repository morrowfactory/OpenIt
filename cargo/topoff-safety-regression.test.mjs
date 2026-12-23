import assert from 'node:assert/strict';
import test from 'node:test';
import { validateResult } from './solver/validation.js?v=pallet-3';
import { diagnoseOperations } from './solver/operations.js?v=pallet-3';

const carton = (productIndex, x, z, topOff = false, palletId = 'P') => ({
  productIndex, palletId, containerIndex: 0, x, y: 0, z, topOff, l: 100, w: 100, h: 100,
});
function sample() {
  const input = {
    mode: 'pallet',
    products: [8, 4].map((kg, i) => ({ sku: 'AB'[i], kg, q: 8, l: 100, w: 100, h: 100, group: 1, maxTopKg: 8 })),
    container: { quantity: 1, l: 1000, w: 400, h: 520, kg: 100, doorHeightMm: 130, doorWidthMm: 300 },
    pallet: { qty: 2, l: 200, w: 100, heightMm: 20, maxH: 120, maxLoadKg: 24, emptyWeightKg: 1,
      allowLooseCargo: false, maxTopKg: 8, topOff: { enabled: true } },
  };
  const deck = { id: 'P', containerIndex: 0, x: 0, y: 0, z: 0, l: 200, w: 100, h: 20,
    totalHeightMm: 120, totalWeightG: 17000 };
  const result = {
    palletPlacements: [deck],
    placements: [carton(0,0,20),carton(0,100,20),carton(1,0,220,true),carton(1,0,120,true)],
  };
  return { input, result, deck, p: input.pallet, c: input.container, a: input.products[0],
    b: input.products[1], boxes: result.placements, top: input.pallet.topOff };
}

function rejects(code, mutate, audit = validateResult) {
  const s = sample();
  mutate(s);
  const { errors } = audit(s.input,s.result);
  assert.ok(errors.some(e => e.code === code), code + ' ' + JSON.stringify(errors));
}

test('原整托按进门高度和整层审核，补箱独立进门再举升，所有重量计入地板及重心', () => {
  const {input,result} = sample();
  const audit = validateResult(input,result);
  assert.deepEqual(audit.errors,[]);
  assert.deepEqual(audit.loadedByProduct,[2,2]);
  assert.equal(audit.containerDiagnostics[0].usedWeightKg,25);
  const ops = diagnoseOperations(input,result);
  assert.deepEqual(ops.errors,[]);
  assert.deepEqual(ops.loadingSteps.map(s=>[s.kind,s.sequence,s.placementIndices,s.palletId,s.heightMm]),[
    ['pallet',1,[0,1],'P',120],['cargo',2,[3],'P',100],['cargo',3,[2],'P',100],
  ]);
  assert.ok(ops.loadingSteps.slice(1).every(s=>s.topOff && s.productIndex===1 && s.carryZMm===s.z+30));
  assert.equal(ops.containerDiagnostics[0].peakFloorLoadKgM2,1250);
  assert.equal(ops.containerDiagnostics[0].centerOfGravityMm.x,84);
  assert.ok(ops.containerDiagnostics[0].loadingSequenceAvailable);
  rejects('PALLET_TOTAL_HEIGHT',({p})=>p.maxH=119);
  rejects('PALLET_HEIGHT_MISMATCH',({deck})=>deck.totalHeightMm=320);
  rejects('PALLET_WEIGHT_MISMATCH',({deck})=>deck.totalWeightG=25000);
  rejects('FLOOR_LOAD',({c})=>c.maxFloorLoadKgM2=1249,diagnoseOperations);
  rejects('CONTAINER_PAYLOAD',({c})=>c.kg=24);
});

test('补箱标记和配置须明确有效，不能伪装成原托货物或绕过订单、组别及限重',()=>{
  rejects('TOP_OFF_DISABLED',({top})=>top.enabled=false);
  rejects('TOP_OFF_DISABLED',({input})=>input.mode='loose');
  for(const setting of [{maxLayers:-1},{maxLayers:100},{maxLayers:1.5},{maxBoxKg:0},{maxBoxKg:100001},
    {clearanceMm:5001},{clearanceMm:-1},{mixed:'false'}])
    rejects('TOP_OFF_SETTINGS',({top})=>Object.assign(top,setting));
  rejects('TOP_OFF_PRODUCT',({b})=>b.canTopOff=false);
  rejects('TOP_OFF_WEIGHT',({top})=>top.maxBoxKg=3.99);
  rejects('TOP_OFF_HEAVY',({a})=>a.kg=3.99);
  rejects('TOP_OFF_CLEARANCE',({top})=>top.clearanceMm=201);
  rejects('TOP_OFF_LAYERS',({top})=>top.maxLayers=1);
  rejects('TOP_OFF_MIXED',({top})=>top.mixed=false);
  rejects('TOP_OFF_MIXED',({p})=>p.packingMode='single-sku');
  rejects('PALLET_PRIORITY_GROUPS',({b})=>b.group=2);
  rejects('QUANTITY_EXCEEDED',({b})=>b.q=1);
  rejects('SCENE_PLACEMENT_MISMATCH',({result,boxes,deck})=>{
    result.sceneItems=[{...deck,kind:'pallet'},...boxes.map(b=>({...b,kind:'cargo',topOff:false}))];
  });
});

test('逐层核验同托支撑、不可堆叠与分摊后的累计顶载，禁止叠托再补',()=>{
  rejects('TOP_OFF_PALLET_LOAD',({p})=>p.maxTopKg=7.99);
  rejects('PALLET_LOAD',({p})=>p.maxLoadKg=23.99);
  rejects('TOP_LOAD',({a})=>a.maxTopKg=7.99);
  rejects('STACK_LAYERS',({a})=>a.maxLayers=2);
  rejects('NOT_STACKABLE',({b})=>b.stackable=false);
  rejects('TOP_OFF_FORBIDDEN_SUPPORT',({a})=>a.canSupportTopOff=false);
  rejects('TOP_OFF_FORBIDDEN_SUPPORT',({b})=>b.canSupportTopOff=false);
  rejects('PALLET_MEMBERSHIP',({boxes})=>delete boxes[2].palletId);
  rejects('PALLET_MEMBERSHIP',({boxes})=>boxes[2].palletId='OTHER');
  rejects('TOP_OFF_SUPPORT',({boxes})=>boxes[1].topOff=true);
  rejects('TOP_OFF_SEQUENCE',({boxes})=>boxes[2].topOff=false);
  rejects('INSUFFICIENT_SUPPORT',({boxes})=>boxes[2].x=1);
  rejects('TOP_OFF_STACK',({result,deck})=>result.palletPlacements.push({...deck,id:'UP',z:320}));
  const {input,result,p,a,c}=sample();
  p.maxTopKg=null;a.maxTopKg=null;c.doorHeightMm=null;
  assert.match(validateResult(input,result).warnings.join(' '),/支撑链.*仅供试算/);
  assert.match(diagnoseOperations(input,result).warnings.join(' '),/柜门通过性未校验.*规划试算/);
});

test('按托由内向外逐段进给，先支撑再跨列补箱，逆序先卸上方单箱',()=>{
  const {input,result,boxes,deck,a,p}=sample();
  input.products.push({sku:'C',kg:2,q:1,l:200,w:100,h:100});
  a.maxTopKg=5;p.maxTopKg=10;p.maxLoadKg=26;
  result.palletPlacements.unshift({...deck,x:300,id:'Q'});
  boxes[2].x=100;boxes[2].z=120;
  boxes.push({...carton(2,0,220,true),l:200},carton(0,300,20,false,'Q'),carton(0,400,20,false,'Q'));
  assert.deepEqual(validateResult(input,result).errors,[]);
  const ops=diagnoseOperations(input,result);
  assert.deepEqual(ops.errors,[]);
  assert.deepEqual(ops.loadingSteps.map(s=>s.placementIndices),[[0,1],[3],[2],[4],[5,6]]);
  a.maxTopKg=4.99;
  assert.ok(validateResult(input,result).errors.some(e=>e.code==='TOP_LOAD'));
});

test('进给考虑当前通道较高的遮挡，横向错开可通过，门端补箱须可进门',()=>{
  const {input,result,boxes,c}=sample();
  boxes.splice(2,1);
  boxes[1].h=200;
  c.h=349;
  assert.ok(diagnoseOperations(input,result).errors.some(e=>e.code==='TOP_OFF_PATH'));
  c.h=350;
  assert.equal(diagnoseOperations(input,result).loadingSteps[1].carryZMm,250);
  boxes[1].y=100;
  assert.equal(diagnoseOperations(input,result).loadingSteps[1].carryZMm,150);
  rejects('TOP_OFF_DOOR',({c})=>c.l=200,diagnoseOperations);
  rejects('TOP_OFF_DOOR',({c,deck,p})=>{
    // 柜门处只有空托板，举升空间也必须扣除底板厚度。
    c.l=deck.l=p.l=300;
  },diagnoseOperations);
  rejects('TOP_OFF_PATH',({c,top})=>{c.h=349;top.clearanceMm=0},diagnoseOperations);
});
