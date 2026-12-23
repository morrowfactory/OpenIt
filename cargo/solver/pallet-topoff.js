import { allowedOrientations } from './core.js?v=pallet-3';

const EPS = 1e-6;
const interval = (x, l, y, w) => Math.max(0, Math.min(x + l, y + w) - Math.max(x, y));

// Only fully exposed faces are used. A carton already bridging two stacks
// divides its weight (and subsequent loads) over the contact rectangles.
function surfaces(input, boxes) {
  const levels = new Map(),
    nodes = [];
  for (const box of [...boxes].sort((a, b) => a.z - b.z)) {
    const { productIndex: i, x, y, z, orientation: o } = box;
    const p = input.products[i],
      l = o.lengthMm,
      w = o.widthMm;
    const node = {
      i,
      x,
      y,
      l,
      w,
      top: z + o.heightMm,
      free: true,
      below: [],
      load: 0,
      limit: p.maxTopKg ?? Infinity,
      layers: p.stackable === false || p.canSupportTopOff === false ? 0 : (p.maxLayers ?? Infinity) - 1,
    };
    for (const lower of levels.get(z) ?? []) {
      const area = interval(x, l, lower.x, lower.l) * interval(y, w, lower.y, lower.w);
      if (!area) continue;
      lower.free = false;
      node.layers = Math.min(node.layers, lower.layers - 1);
      node.below.push([lower, area / (l * w)]);
    }
    nodes.push(node);
    if (!levels.has(node.top)) levels.set(node.top, []);
    levels.get(node.top).push(node);
  }
  for (const n of nodes.slice().reverse()) {
    for (const [below, fraction] of n.below) below.load += (n.load + input.products[n.i].kg) * fraction;
  }
  return nodes.filter(n => n.free && n.layers > 0);
}

// Accumulate shared paths before applying a load to a lower carton.
function loadShares(face) {
  const shares = new Map([[face, 1]]);
  let level = shares;
  while (level.size) {
    const next = new Map();
    for (const [node, share] of level)
      for (const [lower, ratio] of node.below) {
        const value = ratio * share;
        next.set(lower, (next.get(lower) ?? 0) + value);
        shares.set(lower, (shares.get(lower) ?? 0) + value);
      }
    level = next;
  }
  return shares;
}

export function topOffPlanner(input, products, stopped) {
  const { pallet: p, container: c } = input;
  const settings = p.topOff;
  const ceiling = c.h - Math.max(30, settings.clearanceMm ?? 200);
  const mixed = settings.mixed !== false && p.packingMode !== 'single-sku';
  const choices = products.flatMap((b, i) => {
    const item = input.products[i];
    if (!b.quantity || item.canTopOff === false || item.kg > (settings.maxBoxKg ?? 10)) return [];
    const byLoad = item.maxTopKg == null ? Infinity : 1 + Math.floor((item.maxTopKg + EPS) / item.kg);
    const layers =
      !b.stackable || item.canSupportTopOff === false ? 1 : Math.min(byLoad, b.maxStackLayers ?? Infinity);
    return allowedOrientations(b)
      .filter(o => o.widthMm <= (c.doorWidthMm ?? Infinity) && o.heightMm <= (c.doorHeightMm ?? Infinity))
      .map(o => ({
        i,
        o,
        layers,
        kg: item.kg,
        cube: item.originalVolumeMm3 ?? item.l * item.w * item.h,
        group: b.priorityGroup,
      }));
  });

  function fill(deck, boxes, left, payloadG, room, pure = false) {
    const added = [];
    const tare = deck.emptyWeightG / 1000,
      gross = deck.totalWeightG / 1000;
    let budget = Math.min(
      payloadG / 1000,
      p.maxTopKg ?? Infinity,
      (p.maxLoadKg ?? 1000) + tare - gross,
      ((c.maxFloorLoadKgM2 ?? Infinity) * deck.lengthMm * deck.widthMm) / 1e6 - gross
    );
    if (!choices.length || budget <= 0 || !room || deck.z) return added;
    for (const face of surfaces(input, boxes)) {
      if (stopped() || !room || budget <= 0) break;
      const space = ceiling - face.top;
      if (space <= 0) continue;
      const shares = loadShares(face);
      let capacity = budget;
      for (const [n, f] of shares) capacity = Math.min(capacity, (n.limit - n.load) / f);
      let best;
      for (const option of choices) {
        const { i, o, kg, group, cube } = option;
        if (
          !left[i] ||
          group !== deck.priorityGroup ||
          (i !== face.i && (!mixed || pure || kg > input.products[face.i].kg))
        )
          continue;
        const nx = Math.floor(face.l / o.lengthMm),
          ny = Math.floor(face.w / o.widthMm);
        // A pallet next to the door can leave no room to lift a carton past the lintel.
        const roomAbove =
          c.doorHeightMm != null && deck.x + deck.lengthMm > c.l - o.lengthMm
            ? Math.min(space, c.doorHeightMm - 30 - face.top)
            : space;
        const layers = Math.min(
          face.layers,
          option.layers,
          settings.maxLayers || Infinity,
          Math.floor(roomAbove / o.heightMm)
        );
        const count = Math.min(left[i], room, Math.floor((capacity + EPS) / kg), layers * nx * ny);
        if (count < 1) continue;
        const score = count * (input.optimizationGoal === 'max-count' ? 1 : cube);
        const aligned = i === face.i && face.l === o.lengthMm && face.w === o.widthMm;
        if (!best || score > best.score || (score === best.score && aligned))
          best = { i, o, kg, nx, ny, count, score };
      }
      if (!best) continue;
      const { i, o, kg, nx, ny, count } = best;
      const cols = Math.min(nx, count),
        rows = Math.min(ny, Math.ceil(count / cols));
      const x = face.x + (face.l - cols * o.lengthMm) / 2,
        y = face.y + (face.w - rows * o.widthMm) / 2;
      for (let k = 0; k < count; k++)
        added.push({
          topOff: true,
          productIndex: i,
          sku: products[i].sku,
          palletId: deck.id,
          priorityGroup: deck.priorityGroup,
          containerIndex: deck.containerIndex,
          x: x + (k % cols) * o.lengthMm,
          y: y + (Math.floor(k / cols) % rows) * o.widthMm,
          z: face.top + Math.floor(k / (cols * rows)) * o.heightMm,
          orientation: o,
        });
      room -= count;
      left[i] -= count;
      budget -= count * kg;
      for (const [n, f] of shares) n.load += count * kg * f;
    }
    return added;
  }

  // Offer both the original and the topped quantities to the order allocator.
  // The actual remaining inventory is debited only when the selected pallet is built.
  function extend(pattern, slot, pure) {
    if (pattern.size > 2000 || stopped()) return pattern;
    const left = products.map((b, i) => b.quantity - pattern.counts[i]);
    if (left.some(n => n < 0)) return pattern;
    const h = p.heightMm ?? 144,
      boxes = [];
    let weight = (p.emptyWeightKg ?? 0) * 1000;
    for (const { i, x, y, z = 0, n, o } of pattern.columns) {
      weight += n * products[i].weightG;
      for (let k = 0; k < n; k++) boxes.push({ x, y, z: h + z + k * o.heightMm, orientation: o, productIndex: i });
    }
    const mock = {
      totalWeightG: weight,
      emptyWeightG: (p.emptyWeightKg ?? 0) * 1000,
      lengthMm: slot.l,
      widthMm: slot.w,
      priorityGroup: products[boxes[0].productIndex].priorityGroup,
    };
    const extra = fill(mock, boxes, left, c.kg * 1000 - weight, 10000 - boxes.length, pure);
    if (!extra.length) return pattern;
    const counts = products.map((b, i) => b.quantity - left[i]);
    return { ...pattern, counts, size: pattern.size + extra.length, kinds: counts.filter(Boolean).length };
  }
  return { fill, extend };
}
