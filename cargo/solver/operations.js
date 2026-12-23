// Operational diagnostics are separate from geometric/result validation.
import { palletBelow } from './validation.js?v=pallet-3';

const EPS = 1e-6;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const intersects = (a, b, axis, end) => Math.min(a[end], b[end]) - Math.max(a[axis], b[axis]) > EPS;

function normalize(item, index, kind, input) {
  const p = item.originMm ?? item, d = item.dimensionsMm ?? item.orientation ?? item;
  const l = d.lengthMm ?? d.length ?? item.l, w = d.widthMm ?? d.width ?? item.w, h = d.heightMm ?? d.height ?? item.h;
  const productIndex = item.productIndex ?? item.pi;
  return { ...item, index, id: item.id ?? `${kind}-${index}`, kind, productIndex,
    containerIndex: item.containerIndex ?? item.ci, x: p.x, y: p.y, z: p.z, l, w, h,
    x2: p.x + l, y2: p.y + w, z2: p.z + h,
    weightKg: kind === 'cargo' ? input.products[productIndex]?.kg ?? 0 : (finite(input.pallet?.emptyWeightKg) ? input.pallet.emptyWeightKg : finite(item.emptyWeightG) ? item.emptyWeightG / 1000 : 0),
    priorityGroup: input.products[productIndex]?.group ?? 1 };
}

function allowedSizes(product) {
  const { l, w, h } = product, sizes = [[l, w, h]];
  if (product.rotate) sizes.push([w, l, h]);
  if (product.side) { sizes.push([l, h, w], [w, h, l]); if (product.rotate) sizes.push([h, l, w], [h, w, l]); }
  return sizes;
}

function contactArea(a, b) {
  return Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y, b.y));
}

function transportedUnits(cargo, pallets, input, fail) {
  if (input.mode !== 'pallet') return cargo.map(box => ({ ...box, placementIndices: [box.index], cartonCount: 1 }));
  const units = pallets.map(pallet => ({ ...pallet, deckTop: pallet.z2, placementIndices: [], cartonCount: 0, priorityGroup: 1, extras: [] }));
  for (const box of cargo) {
    const unit = palletBelow(box, units);
    if (!unit || (box.palletId != null && box.palletId !== unit.id)) { fail('PALLET_MEMBERSHIP', '无法确定货物属于哪个整托，装卸步骤无法确认。', box); continue; }
    if (box.topOff) {
      if (!input.pallet?.topOff?.enabled || box.palletId !== unit.id) fail('TOP_OFF_MEMBERSHIP', '补箱未启用或未指定所属托盘。', box);
      unit.extras.push({ ...box, placementIndices: [box.index], cartonCount: 1 });
      continue;
    }
    if (unit.cartonCount && unit.priorityGroup !== box.priorityGroup) fail('PALLET_PRIORITY_GROUPS', '同一托盘混入不同装卸组，无法按组整托卸出。', unit);
    unit.priorityGroup = box.priorityGroup;
    unit.placementIndices.push(box.index);
    unit.cartonCount++;
    unit.z2 = Math.max(unit.z2, box.z2);
    unit.weightKg += box.weightKg;
  }
  for (const unit of units) unit.h = unit.z2 - unit.z;
  return units;
}

function loadOrder(units, input, fail) {
  const outgoing = units.map(() => new Set()), degrees = units.map(() => 0);
  const edge = (from, to) => { if (!outgoing[from].has(to)) { outgoing[from].add(to); degrees[to]++; } };
  for (let a = 0; a < units.length; a++) for (let b = a + 1; b < units.length; b++) {
    const first = units[a], second = units[b];
    if (Math.abs(first.z2 - second.z) <= EPS && contactArea(first, second) > EPS) edge(a, b);
    if (Math.abs(second.z2 - first.z) <= EPS && contactArea(first, second) > EPS) edge(b, a);
    if (!first.topOff && intersects(first, second, 'y', 'y2') && intersects(first, second, 'z', 'z2')) {
      if (first.x2 <= second.x + EPS) edge(a, b);
      if (second.x2 <= first.x + EPS) edge(b, a);
    }
  }
  const pending = new Set(units.map((_, index) => index)), ordered = [];
  while (pending.size) {
    // Every lower-numbered unloading group must be loaded first. A dependency
    // on a later group makes the sequence infeasible rather than silently reordered.
    const activeGroup = Math.min(...[...pending].map(index => units[index].priorityGroup));
    let next = -1;
    for (const index of pending) {
      if (degrees[index] || units[index].priorityGroup !== activeGroup) continue;
      if (next === -1 || units[index].x < units[next].x - EPS || Math.abs(units[index].x - units[next].x) <= EPS && (units[index].z < units[next].z - EPS || Math.abs(units[index].z - units[next].z) <= EPS && units[index].y < units[next].y)) next = index;
    }
    if (next === -1) {
      fail('LOADING_SEQUENCE', '支撑、柜门方向或装卸组顺序相互阻挡，未找到可执行装载顺序。', units[[...pending][0]]);
      return [];
    }
    pending.delete(next);
    ordered.push(units[next]);
    for (const index of outgoing[next]) degrees[index]--;
  }
  return ordered;
}

// Translate from the door above the existing skyline and lower vertically.
// A low lintel requires an unobstructed carton-length lift zone inside the door.
// Reversing these same moves in reverse step order gives the unloading path.
function carryHeight(box, loaded, container, fail) {
  let z = box.z, entry = 0;
  for (const lower of loaded) {
    if (lower.x2 <= box.x + EPS || !intersects(box, lower, 'y', 'y2')) continue;
    z = Math.max(z, lower.z2);
    if (lower.x2 > container.l - box.l + EPS) entry = Math.max(entry, lower.z2);
  }
  const carry = z + 30;
  if (carry + box.h > container.h + EPS)
    fail('TOP_OFF_PATH', '补箱沿柜门方向进给和下放时，越过已装货物的举升净空不足 30 mm。', box);
  if ((finite(container.doorWidthMm) && box.w > container.doorWidthMm + EPS) ||
      (finite(container.doorHeightMm) && entry + (entry ? 30 : 0) + box.h > container.doorHeightMm + EPS))
    fail('TOP_OFF_DOOR', '补箱无法按当前朝向从柜门送入并在柜内举升。', box);
  return carry;
}

function loadingSequence(units, boxes, input, fail) {
  const steps = [], placed = [];
  const includeExtras = units.some(u => u.extras?.length);
  const append = (unit, extra = {}) => steps.push({
    sequence: steps.length + 1, containerIndex: unit.containerIndex, kind: unit.kind, id: unit.id,
    ...(unit.kind === 'cargo' ? { productIndex: unit.productIndex } : { palletId: unit.id }),
    placementIndices: unit.placementIndices, cartonCount: unit.cartonCount, priorityGroup: unit.priorityGroup,
    x: unit.x, y: unit.y, z: unit.z, lengthMm: unit.l, widthMm: unit.w, heightMm: unit.h,
    instruction: unit.kind === 'pallet' ? `整托装入（${unit.cartonCount} 箱）` : '按此位置装入单箱',
    ...extra,
  });
  for (const unit of loadOrder(units, input, fail)) {
    append(unit);
    if (!includeExtras) continue;
    placed.push({ ...unit, z2: unit.deckTop });
    for (const i of unit.placementIndices) placed.push(boxes.get(i));
    for (const box of loadOrder(unit.extras, input, fail)) {
      if (box.priorityGroup !== unit.priorityGroup) fail('PALLET_PRIORITY_GROUPS', '补箱须与整托同组。', box);
      const carryZMm = carryHeight(box, placed, input.container, fail);
      append(box, { topOff: true, palletId: unit.id, carryZMm, instruction: '整托就位后在柜内补装单箱' });
      placed.push(box);
    }
  }
  return steps;
}

function floorLoads(boxes) {
  const totalLoads = new Map(boxes.map(box => [box, box.weightKg]));
  const surfaces = new Map();
  for (const box of boxes) {
    const key = Math.round(box.z2 / EPS);
    if (!surfaces.has(key)) surfaces.set(key, []);
    surfaces.get(key).push(box);
  }
  for (const box of [...boxes].sort((a, b) => b.z - a.z)) {
    if (Math.abs(box.z) <= EPS) continue;
    const key = Math.round(box.z / EPS);
    const supports = [key-1,key,key+1].flatMap(k => surfaces.get(k) ?? []).filter(lower => lower !== box && Math.abs(lower.z2 - box.z) <= EPS)
      .map(lower => ({ lower, area: contactArea(box, lower) })).filter(link => link.area > EPS);
    const totalArea = supports.reduce((sum, link) => sum + link.area, 0);
    for (const { lower, area } of supports) totalLoads.set(lower, totalLoads.get(lower) + totalLoads.get(box) * area / totalArea);
  }
  return boxes.filter(box => Math.abs(box.z) <= EPS).map(box => ({ id: box.id, kind: box.kind,
    loadKg: totalLoads.get(box), footprintM2: box.l * box.w / 1e6,
    loadKgM2: totalLoads.get(box) / (box.l * box.w / 1e6) }));
}

export function diagnoseOperations(input, result) {
  const errors = [], warnings = new Set(), container = input.container;
  let errorCount = 0;
  const fail = (code, message, item) => {
    errorCount++;
    if (errors.length < 100) errors.push({ code, message, ...(item ? { containerIndex: item.containerIndex,
      ...(item.kind === 'cargo' ? { productIndex: item.productIndex, placementIndex: item.index } : {}) } : {}) });
  };
  const cargo = (result.placements ?? (result.sceneItems ?? []).filter(item => item.kind === 'cargo')).map((item, index) => normalize(item, index, 'cargo', input));
  const pallets = (result.palletPlacements ?? (result.sceneItems ?? []).filter(item => item.kind === 'pallet')).map((item, index) => normalize(item, index, 'pallet', input));
  if (finite(input.pallet?.emptyWeightKg)) for (const pallet of pallets) {
    if (finite(pallet.emptyWeightG) && Math.abs(input.pallet.emptyWeightKg - pallet.emptyWeightG / 1000) > EPS) fail('PALLET_TARE_MISMATCH', '结果中的托盘自重与输入自重不一致，载荷按输入自重复算。', pallet);
  }
  const widthKnown = finite(container.doorWidthMm) && container.doorWidthMm > 0;
  const heightKnown = finite(container.doorHeightMm) && container.doorHeightMm > 0;
  const doorChecked = widthKnown && heightKnown;
  if (!doorChecked) warnings.add('未完整提供实际柜门净宽和净高，缺失尺寸的柜门通过性未校验。');
  const floorChecked = finite(container.maxFloorLoadKgM2) && container.maxFloorLoadKgM2 > 0;
  if (!floorChecked) warnings.add('未提供地板承载限制，地板载荷未校验。');
  else warnings.add('地板载荷按底层货物或托盘外轮廓面积估算；托盘脚、轮子等实际接触点的局部载荷未校验。');
  const longitudinalChecked = finite(container.maxLongitudinalOffsetMm) && container.maxLongitudinalOffsetMm >= 0;
  const lateralChecked = finite(container.maxLateralOffsetMm) && container.maxLateralOffsetMm >= 0;
  if (!longitudinalChecked || !lateralChecked) warnings.add('未提供完整的纵向、横向重心偏移限制，未提供方向的重心安全范围未校验。');
  if (pallets.length && !finite(input.pallet?.emptyWeightKg)) warnings.add('托盘自重未提供；重心与地板载荷仅计入已知重量。');
  warnings.add('装卸顺序按轴向平移和支撑依赖检查；人员、叉车、绑扎操作及转向所需空间未校验。');
  if (cargo.some(box => box.topOff)) warnings.add('柜内补箱仅供规划试算。按箱体直线进给并预留 30 mm 举升空间，实际门洞位置、侧向操作、搬运工具、包装承重及固定方式须现场复核。');
  const containerDiagnostics = [], loadingSteps = [];
  for (let containerIndex = 0; containerIndex < (container.quantity ?? 1); containerIndex++) {
    const cargoBoxes = cargo.filter(box => box.containerIndex === containerIndex), palletBoxes = pallets.filter(box => box.containerIndex === containerIndex);
    const boxes = [...cargoBoxes, ...palletBoxes], units = transportedUnits(cargoBoxes, palletBoxes, input, fail);
    for (const unit of units) {
      if (unit.kind === 'pallet') {
        if ((widthKnown && unit.w > container.doorWidthMm + EPS) || (heightKnown && unit.z2 > container.doorHeightMm + EPS)) fail('PALLET_DOOR', '整托按当前运输朝向和装入高度无法通过柜门净宽或净高。', unit);
      } else if (doorChecked) {
        const product = input.products[unit.productIndex];
        const canPass = allowedSizes(product).some(([, w, h]) => w <= container.doorWidthMm + EPS && h <= container.doorHeightMm + EPS);
        if (!canPass) fail('CARGO_DOOR', '单箱所有允许朝向均无法通过柜门。', unit);
        else if (unit.w > container.doorWidthMm + EPS || unit.h > container.doorHeightMm + EPS) warnings.add(`产品 ${product.sku ?? unit.productIndex + 1} 需换向通过柜门，柜内转向空间未校验。`);
      }
    }
    const totalWeightKg = boxes.reduce((sum, box) => sum + box.weightKg, 0);
    const centerOfGravityMm = totalWeightKg ? Object.fromEntries(['x', 'y', 'z'].map((axis, i) => [axis,
      boxes.reduce((sum, box) => sum + (box[axis] + [box.l, box.w, box.h][i] / 2) * box.weightKg, 0) / totalWeightKg])) : null;
    const longitudinalOffsetMm = centerOfGravityMm ? Math.abs(centerOfGravityMm.x - container.l / 2) : null;
    const lateralOffsetMm = centerOfGravityMm ? Math.abs(centerOfGravityMm.y - container.w / 2) : null;
    if (centerOfGravityMm && longitudinalChecked && longitudinalOffsetMm > container.maxLongitudinalOffsetMm + EPS) fail('LONGITUDINAL_CENTER', '纵向重心偏移超过输入限制。', { containerIndex });
    if (centerOfGravityMm && lateralChecked && lateralOffsetMm > container.maxLateralOffsetMm + EPS) fail('LATERAL_CENTER', '横向重心偏移超过输入限制。', { containerIndex });
    const floorContacts = floorLoads(boxes), peakFloorLoadKgM2 = floorContacts.length ? Math.max(...floorContacts.map(contact => contact.loadKgM2)) : 0;
    if (floorChecked && peakFloorLoadKgM2 > container.maxFloorLoadKgM2 + EPS) fail('FLOOR_LOAD', '底层承载区域的估算地板载荷超过输入限制。', { containerIndex });
    const steps = loadingSequence(units, new Map(cargoBoxes.map(box => [box.index, box])), input, fail);
    loadingSteps.push(...steps);
    containerDiagnostics.push({ containerIndex, centerOfGravityMm, longitudinalOffsetMm, lateralOffsetMm, peakFloorLoadKgM2,
      floorContacts, doorChecked, floorLoadStatus: floorChecked ? 'footprint-estimate' : 'not-checked',
      longitudinalCenterChecked: longitudinalChecked, lateralCenterChecked: lateralChecked,
      loadingSequenceAvailable: steps.length === units.length + units.reduce((n, unit) => n + (unit.extras?.length ?? 0), 0) });
  }
  return { valid: errorCount === 0, errors, errorCount, errorsTruncated: errorCount > errors.length,
    warnings: [...warnings], containerDiagnostics, loadingSteps, doorChecked,
    sequenceModel: '散箱先装支撑箱，同高度与宽度投影重叠时深处先装。装卸组号较小者先装。整托就位后完成该托的柜内补箱，再装下一托。卸货按每柜步骤逆序。' };
}
