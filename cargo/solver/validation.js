// Independent result audit. Deliberately does not import packing predicates.
const EPS = 1e-6;
const MAX_ERRORS = 100;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const close = (a, b) => Math.abs(a - b) <= EPS;
const overlap = (a, a2, b, b2) => Math.min(a2, b2) - Math.max(a, b);
const hasStackLimits = spec => [spec.emptyWeightKg, spec.maxLoadKg, spec.maxTopKg].every(finite);

function boxOf(item, index, kind) {
  const origin = item.originMm ?? item;
  const size = item.dimensionsMm ?? item.orientation ?? item;
  const l = size.lengthMm ?? size.length ?? item.l;
  const w = size.widthMm ?? size.width ?? item.w;
  const h = size.heightMm ?? size.height ?? item.h;
  return { ...item, index, kind, id: item.id ?? `${kind}-${index}`,
    productIndex: item.productIndex ?? item.pi, containerIndex: item.containerIndex ?? item.ci,
    x: origin.x, y: origin.y, z: origin.z, l, w, h,
    x2: origin.x + l, y2: origin.y + w, z2: origin.z + h,
    supporters: [], topLoadKg: 0, layersAbove: 0, supportRatio: 0 };
}

function normalized(result) {
  const source = result.placements ?? (result.sceneItems ?? []).filter(item => item.kind === 'cargo');
  const pallets = result.palletPlacements ?? (result.sceneItems ?? []).filter(item => item.kind === 'pallet');
  return { cargo: source.map((item, index) => boxOf(item, index, 'cargo')),
    pallets: pallets.map((item, index) => boxOf(item, index, 'pallet')) };
}

function permittedDimensions(product) {
  const { l, w, h } = product;
  const dimensions = [[l, w, h]];
  if (product.rotate) dimensions.push([w, l, h]);
  if (product.side) {
    dimensions.push([l, h, w], [w, h, l]);
    if (product.rotate) dimensions.push([h, l, w], [h, w, l]);
  }
  return dimensions;
}

function contactRectangle(upper, lower) {
  const x = Math.max(upper.x, lower.x), x2 = Math.min(upper.x2, lower.x2);
  const y = Math.max(upper.y, lower.y), y2 = Math.min(upper.y2, lower.y2);
  return x2 - x > EPS && y2 - y > EPS ? { x, x2, y, y2, area: (x2 - x) * (y2 - y) } : null;
}

// Sweep the rectangle union so overlapping supports cannot inflate coverage.
function unionArea(rectangles) {
  const xs = [...new Set(rectangles.flatMap(rect => [rect.x, rect.x2]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 1; i < xs.length; i++) {
    const intervals = rectangles.filter(rect => rect.x < xs[i] && rect.x2 > xs[i - 1])
      .map(rect => [rect.y, rect.y2]).sort((a, b) => a[0] - b[0]);
    let end = -Infinity, length = 0;
    for (const [a, b] of intervals) { length += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
    area += (xs[i] - xs[i - 1]) * length;
  }
  return area;
}

function eachOverlappingPair(boxes, visit) {
  const sorted = [...boxes].sort((a, b) => a.x - b.x);
  let active = [];
  for (const box of sorted) {
    active = active.filter(other => other.x2 > box.x + EPS);
    for (const other of active) {
      if (overlap(box.y, box.y2, other.y, other.y2) > EPS && overlap(box.z, box.z2, other.z, other.z2) > EPS) visit(other, box);
    }
    active.push(box);
  }
}

function longitudinalGaps(boxes, limitMm) {
  const sorted = [...boxes].sort((a, b) => a.x - b.x), seen = new Set();
  let maxInternalGapMm = 0;
  for (const box of sorted) {
    // First later x with intersecting Y/Z projection is this carton’s neighbour.
    // No later neighbour means door-side free space, not an internal gap.
    for (const later of sorted) {
      if (later.x < box.x2 - EPS || overlap(box.y, box.y2, later.y, later.y2) <= EPS || overlap(box.z, box.z2, later.z, later.z2) <= EPS) continue;
      const gap = Math.max(0, later.x - box.x2);
      maxInternalGapMm = Math.max(maxInternalGapMm, gap);
      if (gap > limitMm + EPS) {
        const key = `${Math.round(box.x2 / EPS)}:${Math.round(later.x / EPS)}`;
        seen.add(key);
      }
      break;
    }
  }
  return { maxInternalGapMm, oversizedGapCount: seen.size };
}

// An upper carton is also above the lower deck. Assign it to the highest
// containing deck, independently of any pallet ID supplied by the solver.
export function palletBelow(box, pallets) {
  let deck;
  for (const p of pallets) {
    if (p.z + p.h > box.z + EPS || box.x < p.x - EPS || box.x2 > p.x2 + EPS ||
        box.y < p.y - EPS || box.y2 > p.y2 + EPS) continue;
    if (!deck || p.z > deck.z) deck = p;
  }
  return deck;
}

function checkFullLayers(pallet, edge, fail) {
  const layers = new Map();
  for (const box of pallet.members) {
    const key = Math.round(box.z / EPS);
    const layer = layers.get(key) ?? [];
    layer.push(box);
    layers.set(key, layer);
  }
  for (const layer of layers.values()) {
    const first = layer[0];
    const capacity = Math.floor((pallet.l - 2 * edge + EPS) / first.l) * Math.floor((pallet.w - 2 * edge + EPS) / first.w);
    if (layer.length !== capacity || layer.some(box => !close(box.l, first.l) || !close(box.w, first.w) || !close(box.h, first.h))) {
      fail('PALLET_INCOMPLETE_LAYER', '禁用散货时，每层必须以相同朝向排满可用托面。', pallet);
    }
  }
}

function checkPallets(pallets, cargo, input, fail) {
  const spec = input.pallet ?? {}, edge = spec.edgeMm ?? 0;
  if (!finite(edge) || edge < 0) fail('PALLET_EDGE', '托盘留边尺寸无效。');
  if (new Set(pallets.map(p => p.id)).size !== pallets.length) fail('PALLET_ID', '柜内托盘编号重复。');
  for (const p of pallets) { p.members = []; p.extras = []; }
  for (const box of cargo) {
    const p = palletBelow(box, pallets);
    if (!p || ((box.topOff || box.palletId != null) && box.palletId !== p.id)) {
      fail('PALLET_MEMBERSHIP', '货物位置与所属托盘不符或超出托盘边界。', box);
      continue;
    }
    if (Math.min(box.x - p.x, box.y - p.y, p.x2 - box.x2, p.y2 - box.y2) + EPS < edge) {
      fail('PALLET_EDGE', '箱子侵入托盘四周的预留范围。', box);
    }
    box.deck = p;
    // Only the original cartons travel through the door with this pallet.
    (box.topOff ? p.extras : p.members).push(box);
  }
  for (const p of pallets) {
    if (!p.members.length) fail('PALLET_EMPTY', '已用托盘没有对应货物。', p);
    if ((spec.forkEntry === 'short' && p.w > p.l + EPS) || (spec.forkEntry === 'long' && p.w < p.l - EPS)) {
      fail('PALLET_FORK_ENTRY', '整托面向柜门的一边不符合指定进叉方向。', p);
    }
    const single = spec.packingMode === 'single-sku' || spec.allowLooseCargo === false;
    if (single && new Set(p.members.map(box => box.productIndex)).size > 1) fail('PALLET_MIXED', '当前设置要求同一托盘只装同款产品。', p);
    if (spec.allowLooseCargo === false) checkFullLayers(p, edge, fail);
    const groups = new Set([...p.members, ...p.extras].map(box => input.products[box.productIndex].group ?? 1));
    if (groups.size > 1) fail('PALLET_PRIORITY_GROUPS', '同一托盘不能混入不同装卸组。', p);
    p.group = groups.values().next().value;
    const height = p.members.reduce((max, box) => Math.max(max, box.z2 - p.z), p.h);
    const limit = spec.maxH ?? spec.h;
    if (finite(limit) && height > limit + EPS) fail('PALLET_TOTAL_HEIGHT', '实测含托高度超过输入上限。', p);
    if (finite(p.totalHeightMm) && !close(p.totalHeightMm, height)) fail('PALLET_HEIGHT_MISMATCH', '托盘汇总高度与实际箱体顶高不一致。', p);
    const grossKg = p.members.reduce((sum, box) => sum + box.weightKg, p.weightKg);
    if (p.totalWeightG != null && (!finite(p.totalWeightG) || !close(p.totalWeightG / 1000, grossKg))) fail('PALLET_WEIGHT_MISMATCH', '整托汇总重量与货物及托盘自重之和不一致。', p);
    if (p.extras.length && finite(spec.maxTopKg) && p.extras.reduce((kg, box) => kg + box.weightKg, 0) > spec.maxTopKg + EPS)
      fail('TOP_OFF_PALLET_LOAD', '整托补箱合计重量超过整托顶部承重。', p);
    if (close(p.z, 0)) continue;
    if (spec.allowStack !== true) fail('PALLET_NOT_ON_FLOOR', '托盘必须落地，当前不允许叠托。', p);
    if (!hasStackLimits(spec)) fail('PALLET_STACK_LIMITS', '叠托必须提供托盘自重、额定载重和整托顶部承重。', p);
    if (finite(spec.maxTopKg) && grossKg > spec.maxTopKg + EPS) fail('PALLET_STACK_LOAD', '上托含自重的总重量超过下托顶部承重。', p);
    const base = pallets.find(b => close(b.z, 0) && ['x', 'y', 'l', 'w'].every(key => close(b[key], p[key])));
    if (!base || base.upper) {
      fail('PALLET_STACK_ALIGNMENT', '叠托仅允许双层，须与落地托盘尺寸相同且完全正对。', p);
      continue;
    }
    base.upper = p;
    for (const box of base.members) {
      const product = input.products[box.productIndex];
      if ((product.group ?? 1) !== p.group) fail('PALLET_STACK_GROUP', '上下整托必须属于同一装卸组。', box);
      if (!finite(product.maxTopKg)) fail('PALLET_STACK_RATING', '叠托下层纸箱必须提供顶部承重。', box);
    }
  }
  for (const p of pallets) if (p.extras.length && (p.upper || !close(p.z, 0)))
    fail('TOP_OFF_STACK', '叠托的上托和下托均不允许柜内补箱。', p);
}

function checkTopContact(box, lower, sameSku, fail) {
  if (lower.kind !== 'cargo' || !box.deck || lower.deck !== box.deck) {
    fail('TOP_OFF_SUPPORT', '补箱必须由同托箱顶完整支撑，不能直接落在托板或跨托。', box);
    return;
  }
  if (sameSku && box.productIndex !== lower.productIndex)
    fail('TOP_OFF_MIXED', '当前设置仅允许在同款货物上补箱。', box);
  if (box.weightKg > lower.weightKg + EPS)
    fail('TOP_OFF_HEAVY', '补箱不能比直接支撑它的单箱更重。', box);
}

function checkVirtualWalls(cargo, pallets, products, fail) {
  const spans = new Map();
  const add = (group, box) => {
    const span = spans.get(group) ?? { min: Infinity, max: -Infinity, box };
    span.min = Math.min(span.min, box.x); span.max = Math.max(span.max, box.x2);
    spans.set(group, span);
  };
  for (const box of cargo) add(products[box.productIndex].group ?? 1, box);
  for (const pallet of pallets) if (pallet.group != null) add(pallet.group, pallet);
  const sorted = [...spans].sort((a, b) => a[0] - b[0]);
  let previousEnd = -Infinity;
  for (const [group, span] of sorted) {
    if (span.min < previousEnd - EPS) fail('PRIORITY_VIRTUAL_WALL', `装卸组 ${group} 与更早装载组的纵向区域重叠或前后顺序颠倒。`, span.box);
    previousEnd = Math.max(previousEnd, span.max);
  }
}

export function validateResult(input, result) {
  const errors = [], warningSet = new Set();
  let errorCount = 0;
  const fail = (code, message, item) => {
    errorCount++;
    if (errors.length < MAX_ERRORS) errors.push({ code, message,
      ...(item ? { containerIndex: item.containerIndex, ...(item.kind === 'cargo' ? { productIndex: item.productIndex, placementIndex: item.index } : { palletId: item.id }) } : {}) });
  };
  const warn = message => warningSet.add(message);
  const { cargo, pallets } = normalized(result);
  const top = { clearanceMm: 200, maxBoxKg: 10, maxLayers: 0, mixed: true, ...input.pallet?.topOff };
  const enabled = input.mode === 'pallet' && top.enabled === true;
  if (enabled && (!Number.isInteger(top.clearanceMm) || top.clearanceMm < 0 || top.clearanceMm > 5000 ||
      !finite(top.maxBoxKg) || top.maxBoxKg <= 0 || top.maxBoxKg > 100000 || !Number.isInteger(top.maxLayers) ||
      top.maxLayers < 0 || top.maxLayers > 99 || typeof top.mixed !== 'boolean'))
    fail('TOP_OFF_SETTINGS', '柜内补箱的净空、单重、层数或混装设置无效。');
  const palletTypes = input.pallet ? [input.pallet, ...(input.pallet.alternatives ?? [])] : [];
  const used = palletTypes.map(() => 0);
  for (const [i, type] of palletTypes.entries()) {
    if (!type || ![type.l, type.w].every(d => finite(d) && d > 0) ||
        ((i > 0 || type.qty != null) && (!Number.isInteger(type.qty) || type.qty < 0))) {
      fail('PALLET_TYPE', `托盘规格 ${i + 1} 的尺寸或库存无效。`);
    }
  }
  if (result.sceneItems) for (const [kind, items, placements] of [['cargo', cargo, result.placements], ['pallet', pallets, result.palletPlacements]]) {
    if (!placements) continue;
    const sceneItems = result.sceneItems.filter(item => item.kind === kind);
    if (sceneItems.length !== items.length) fail('SCENE_COUNT_MISMATCH', kind === 'cargo' ? '场景箱数与实际放置箱数不一致。' : '场景托盘数与实际放置托盘数不一致。');
    for (let index = 0; index < Math.min(items.length, sceneItems.length); index++) {
      const raw = items[index], scene = boxOf(sceneItems[index], index, kind);
      const sameItem = kind === 'pallet'
        ? raw.id === scene.id && (scene.palletTypeIndex == null || scene.palletTypeIndex === (raw.palletTypeIndex ?? 0))
        : raw.productIndex === scene.productIndex && raw.palletId === scene.palletId && (raw.topOff === true) === (scene.topOff === true);
      if (!sameItem || raw.containerIndex !== scene.containerIndex || !['x', 'y', 'z', 'l', 'w', 'h'].every(key => close(raw[key], scene[key]))) fail('SCENE_PLACEMENT_MISMATCH', '场景中的产品、托盘、货柜、位置或尺寸与实际放置结果不一致。', raw);
    }
  }
  const products = input.products ?? [], container = input.container ?? {};
  const quantity = container.quantity ?? 1;
  const loadedByProduct = products.map(() => 0);
  const validBoxes = [];
  if (![container.l, container.w, container.h, container.kg].every(value => finite(value) && value > 0) || !Number.isInteger(quantity) || quantity < 1) {
    fail('INVALID_CONTAINER', '柜体尺寸、载重或数量无效，无法校验。');
  }
  for (const box of [...cargo, ...pallets]) {
    const product = products[box.productIndex];
    if (box.kind === 'cargo') {
      if (!product || !Number.isInteger(box.productIndex)) { fail('UNKNOWN_PRODUCT', '放置结果引用了不存在的产品。', box); continue; }
      loadedByProduct[box.productIndex]++;
      box.weightKg = product.kg;
      if (!finite(box.weightKg) || box.weightKg < 0) { fail('INVALID_WEIGHT', '产品重量无效，无法核对载荷。', box); continue; }
    } else {
      const inputTareKg = input.pallet?.emptyWeightKg;
      box.weightKg = finite(inputTareKg) ? inputTareKg : (finite(box.emptyWeightG) ? box.emptyWeightG / 1000 : 0);
      if (finite(inputTareKg) && finite(box.emptyWeightG) && !close(inputTareKg, box.emptyWeightG / 1000)) fail('PALLET_TARE_MISMATCH', '结果中的托盘自重与输入自重不一致，载荷按输入自重复算。', box);
      if (!finite(box.weightKg) || box.weightKg < 0) { fail('INVALID_WEIGHT', '托盘自重无效，无法核对载荷。', box); continue; }
      if (!finite(input.pallet?.emptyWeightKg)) warn('未提供托盘自重；载重、重心与地板载荷仅计入已知重量，托盘自重未校验。');
    }
    if (![box.x, box.y, box.z, box.l, box.w, box.h].every(finite) || Math.min(box.l, box.w, box.h) <= 0) {
      fail('INVALID_GEOMETRY', '放置坐标或尺寸无效。', box); continue;
    }
    if (!Number.isInteger(box.containerIndex) || box.containerIndex < 0 || box.containerIndex >= quantity) {
      fail('UNKNOWN_CONTAINER', '放置结果超出指定货柜数量。', box); continue;
    }
    if (Math.min(box.x, box.y, box.z) < -EPS || box.x2 > container.l + EPS || box.y2 > container.w + EPS || box.z2 > container.h + EPS) {
      fail('OUT_OF_BOUNDS', '货物或托盘超出柜内边界。', box);
    }
    if (box.kind === 'cargo') {
      if (box.topOff != null && typeof box.topOff !== 'boolean') fail('TOP_OFF_SETTINGS', '柜内补箱标记无效。', box);
      if (box.topOff === true) {
        if (!enabled) fail('TOP_OFF_DISABLED', '未启用柜内补箱，不能将货物排除在整托限高之外。', box);
        if (product.canTopOff === false) fail('TOP_OFF_PRODUCT', '该产品不允许作为补箱。', box);
        if (box.weightKg > top.maxBoxKg + EPS) fail('TOP_OFF_WEIGHT', '补箱超过单箱重量上限。', box);
        if (box.z2 + top.clearanceMm > container.h + EPS) fail('TOP_OFF_CLEARANCE', '补箱至柜顶的净空小于设置值。', box);
        if (!finite(input.pallet?.maxTopKg)) warn('未提供整托顶部承重，柜内补箱仅供试算。');
      }
      if (!permittedDimensions(product).some(([l, w, h]) => close(box.l, l) && close(box.w, w) && close(box.h, h))) fail('ORIENTATION', '箱体尺寸或朝向不符合产品允许的旋转、侧装条件。', box);
      const orientationCode = typeof box.orientation === 'string' ? box.orientation : box.orientation?.code;
      if (box.orientation?.upsideDown || orientationCode?.endsWith('_INVERTED')) fail('ORIENTATION', '当前产品配置不允许倒置。', box);
      if (!finite(product.maxTopKg)) warn(`产品 ${product.sku ?? box.productIndex + 1} 未提供顶部承重，顶部承重未校验。`);
    } else {
      const typeIndex = box.palletTypeIndex ?? (palletTypes.length === 1 ? 0 : undefined);
      const type = Number.isInteger(typeIndex) && palletTypes[typeIndex];
      if (!type) fail('PALLET_TYPE', '托盘未指定有效的库存规格。', box);
      else {
        used[typeIndex]++;
        if (![[type.l, type.w], [type.w, type.l]].some(([l, w]) => close(l, box.l) && close(w, box.w)))
          fail('PALLET_DIMENSIONS', '托盘尺寸与指定库存规格不符。', box);
      }
      if (input.pallet && !close(box.h, input.pallet.heightMm ?? 144)) fail('PALLET_HEIGHT', '托盘底板厚度与输入不符。', box);
    }
    validBoxes.push(box);
  }
  products.forEach((product, index) => {
    if (loadedByProduct[index] > product.q) fail('QUANTITY_EXCEEDED', `产品 ${product.sku ?? index + 1} 装载数量超过订单数量。`);
    if (result.loadedByProduct && result.loadedByProduct[index] !== loadedByProduct[index]) fail('LOADED_COUNT_MISMATCH', `产品 ${product.sku ?? index + 1} 汇总数量与实际放置数量不一致。`);
  });
  if (result.unloaded) {
    const remaining = products.map(() => 0);
    for (const entry of result.unloaded) {
      if (!Number.isInteger(entry.productIndex) || !products[entry.productIndex] || !Number.isInteger(entry.remaining) || entry.remaining < 0) fail('INVALID_UNLOADED', '未装货物明细包含无效产品或数量。');
      else remaining[entry.productIndex] += entry.remaining;
    }
    products.forEach((product, index) => {
      if (remaining[index] + loadedByProduct[index] !== product.q) fail('ORDER_COUNT_MISMATCH', `产品 ${product.sku ?? index + 1} 已装与未装数量之和不等于订单数量。`);
    });
  }
  if (input.mode === 'pallet' && cargo.length && !pallets.length) fail('PALLET_MISSING', '托盘装载结果缺少托盘位置，无法确认支撑与数量。');
  for (const [i, n] of used.entries()) {
    const qty = palletTypes[i]?.qty;
    if (finite(qty) && n > qty) fail('PALLET_QUANTITY', `托盘规格 ${i + 1} 已用 ${n} 托，超过整单库存 ${qty} 托。`);
  }
  if (finite(result.palletsUsed) && result.palletsUsed !== pallets.length) fail('PALLET_COUNT_MISMATCH', '使用托盘汇总数与实际托盘位置不一致。');
  if (pallets.length && !finite(input.pallet?.maxLoadKg)) warn('采用默认托盘承重 1000 kg，未核实实际额定值。');
  if (input.mode === 'pallet' && input.pallet?.allowStack === true) {
    if (!hasStackLimits(input.pallet)) warn('未完整提供托盘自重、额定载重和整托顶部承重，不能叠托。');
    if (input.pallet.edgeMm > 0) warn('托面留边后无法完整支撑同尺寸上托，不能叠托。');
    if (products.some(product => !finite(product.maxTopKg))) warn('未填写顶部承重的产品不能用于叠托下层。');
    if (pallets.some(p => p.z > EPS)) warn('整托叠放按满面支撑、面积分摊载荷估算，托盘脚局部受力与叉车举升空间仍需现场复核。');
  }

  let minimumSupportRatio = cargo.length ? 1 : null;
  let maxInternalGapMm = 0, oversizedGapCount = 0;
  const containerDiagnostics = [];
  for (let containerIndex = 0; containerIndex < quantity; containerIndex++) {
    const boxes = validBoxes.filter(box => box.containerIndex === containerIndex);
    const cargoBoxes = boxes.filter(box => box.kind === 'cargo');
    const palletBoxes = boxes.filter(box => box.kind === 'pallet');
    eachOverlappingPair(boxes, (a, b) => fail('COLLISION', `${a.kind === 'pallet' ? '托盘' : '箱子'}与其他箱体发生碰撞。`, b));
    const gapLimitMm = input.looseCargoMaxGapMm ?? 50;
    const gapStats = input.mode === 'pallet' ? { maxInternalGapMm: 0, oversizedGapCount: 0 } : longitudinalGaps(cargoBoxes, gapLimitMm);
    if (gapStats.oversizedGapCount) warn(`柜 ${containerIndex + 1} 有 ${gapStats.oversizedGapCount} 处纵向截面空隙（可能含顶部台阶）超过 ${gapLimitMm} mm，最大 ${Math.round(gapStats.maxInternalGapMm)} mm；不代表均为可再放单箱的封闭空洞，需评估填充与固定，措施尚未校验。`);
    maxInternalGapMm = Math.max(maxInternalGapMm, gapStats.maxInternalGapMm);
    oversizedGapCount += gapStats.oversizedGapCount;
    const groupMode = input.priorityGroupMode ?? 'virtual-wall';
    if (input.mode === 'pallet' || palletBoxes.length) checkPallets(palletBoxes, cargoBoxes, input, fail);
    if (groupMode === 'virtual-wall') checkVirtualWalls(cargoBoxes, palletBoxes, products, fail);
    for (let i = 0; i < palletBoxes.length; i++) for (let j = 0; j < i; j++) {
      const a = palletBoxes[i], b = palletBoxes[j];
      if (a.upper === b || b.upper === a) continue;
      const dx = Math.max(0, a.x - b.x2, b.x - a.x2), dy = Math.max(0, a.y - b.y2, b.y - a.y2);
      if (Math.hypot(dx, dy) + EPS < (input.pallet?.gap ?? 50)) fail('PALLET_GAP', '相邻托盘的最小净间距不足。', a);
    }
    const surfaces = new Map();
    for (const box of boxes) {
      const key = Math.round(box.z2 / EPS);
      if (!surfaces.has(key)) surfaces.set(key, []);
      surfaces.get(key).push(box);
    }
    for (const box of boxes) {
      if (box.kind === 'pallet' && close(box.z, 0)) continue;
      if (close(box.z, 0)) box.supportRatio = 1;
      else {
        const key = Math.round(box.z / EPS), rectangles = [];
        for (const zKey of [key - 1, key, key + 1]) for (const lower of surfaces.get(zKey) ?? []) {
          if (lower === box || !close(lower.z2, box.z) || (box.kind === 'pallet' && lower.kind !== 'cargo')) continue;
          const contact = contactRectangle(box, lower);
          if (contact) {
            rectangles.push(contact); box.supporters.push({ box: lower, area: contact.area });
            if (box.topOff) checkTopContact(box, lower, !top.mixed || input.pallet?.packingMode === 'single-sku', fail);
            else if (lower.topOff) fail('TOP_OFF_SEQUENCE', '进柜整托货物不能依靠后补的箱子支撑。', box);
            if (groupMode === 'no-cross-stacking' && box.kind === 'cargo' && lower.kind === 'cargo' && (products[box.productIndex].group ?? 1) !== (products[lower.productIndex].group ?? 1)) fail('PRIORITY_CROSS_STACKING', '当前策略禁止不同装卸组上下接触堆叠。', box);
          }
        }
        box.supportRatio = Math.min(1, unionArea(rectangles) / (box.l * box.w));
      }
      minimumSupportRatio = Math.min(minimumSupportRatio, box.supportRatio);
      if (box.supportRatio < 1 - EPS) fail('INSUFFICIENT_SUPPORT', `实际底面支撑仅 ${(box.supportRatio * 100).toFixed(1)}%，未满足完整支撑。`, box);
      if (input.mode === 'pallet' && close(box.z, 0)) fail('CARGO_OFF_PALLET', '托盘模式中货物直接落在柜底，未装在托盘上。', box);
    }
    // Carry the complete load and longest stack path downward through each contact.
    for (const box of [...boxes].sort((a, b) => b.z - a.z)) {
      if (box.kind === 'cargo') {
        const product = products[box.productIndex];
        if (box.topOff && top.maxLayers && box.layersAbove + 1 > top.maxLayers)
          fail('TOP_OFF_LAYERS', '补箱堆叠超过设置的补箱层数。', box);
        if (box.carriesTopOff && product.canSupportTopOff === false)
          fail('TOP_OFF_FORBIDDEN_SUPPORT', '补箱的支撑链中存在不允许承载补箱的产品。', box);
        if (box.carriesTopOff && !finite(product.maxTopKg)) warn('补箱支撑链缺少纸箱顶部承重，柜内补箱仅供试算。');
        if (product.stackable === false && box.layersAbove > 0) fail('NOT_STACKABLE', '不可堆叠产品上方仍有货物。', box);
        if (finite(product.maxLayers) && box.layersAbove + 1 > product.maxLayers) fail('STACK_LAYERS', `以该箱为底的堆叠达 ${box.layersAbove + 1} 层，超过允许层数。`, box);
        if (finite(product.maxTopKg) && box.topLoadKg > product.maxTopKg + EPS) fail('TOP_LOAD', `该箱累计顶载 ${box.topLoadKg.toFixed(2)} kg 超过 ${product.maxTopKg} kg。`, box);
      } else {
        const maxLoadKg = input.pallet?.maxLoadKg ?? 1000;
        if (box.topLoadKg > maxLoadKg + EPS) fail('PALLET_LOAD', `托盘承载重量 ${box.topLoadKg.toFixed(2)} kg 超过 ${maxLoadKg} kg。`, box);
      }
      const contactArea = box.supporters.reduce((sum, link) => sum + link.area, 0);
      for (const link of box.supporters) {
        if (box.topOff || box.carriesTopOff) link.box.carriesTopOff = true;
        link.box.topLoadKg += (box.weightKg + box.topLoadKg) * link.area / contactArea;
        link.box.layersAbove = Math.max(link.box.layersAbove, box.layersAbove + (box.kind === 'cargo' ? 1 : 0));
      }
    }
    const usedWeightKg = boxes.reduce((sum, box) => sum + box.weightKg, 0);
    if (usedWeightKg > container.kg + EPS) fail('CONTAINER_PAYLOAD', '柜内总重量超过货柜额定载重。', { containerIndex });
    const centerOfGravityMm = usedWeightKg ? Object.fromEntries(['x', 'y', 'z'].map((axis, index) => [axis, boxes.reduce((sum, box) => sum + (box[axis] + [box.l, box.w, box.h][index] / 2) * box.weightKg, 0) / usedWeightKg])) : null;
    const usedLengthMm = boxes.length ? Math.max(...boxes.map(box => box.x2)) : 0;
    containerDiagnostics.push({ containerIndex, loadedCount: cargoBoxes.length, palletsUsed: palletBoxes.length, usedWeightKg,
      usedLengthMm, doorFreeLengthMm: Math.max(0, container.l - usedLengthMm), centerOfGravityMm,
      ...gapStats,
      minimumSupportRatio: cargoBoxes.length ? Math.min(...cargoBoxes.map(box => box.supportRatio)) : null });
  }
  return { valid: errorCount === 0, errors, errorCount, errorsTruncated: errorCount > errors.length, warnings: [...warningSet],
    minimumSupportRatio, maxInternalGapMm, oversizedGapCount, securingRequired: oversizedGapCount > 0,
    securingStatus: oversizedGapCount > 0 ? 'not-verified' : 'no-oversized-internal-gap', loadedByProduct, containerDiagnostics,
    loadDistributionModel: '箱体重量与累计顶载按接触面积分配并沿支撑链下传；未模拟包装刚度、动态冲击或应力。' };
}
