import { topOffPlanner } from './pallet-topoff.js?v=pallet-3';
import { normalizeInput, toBrowserResult } from './core.js?v=pallet-3';
import { allocatePatterns, balancedMerit, palletPatterns } from './pallet-patterns.js?v=pallet-3';
import { deckLayouts } from './pallet-layout.js?v=pallet-3';
export { deckLayouts };

const EPS = 1e-6;
const sum = a => a.reduce((s, n) => s + n, 0);
const inventory = p => [p, ...(p.alternatives ?? [])].map(t => t.qty ?? Infinity);
const usableVolume = b => b.originalVolumeMm3 ?? b.l * b.w * b.h;

export function planningInput(input) {
  if (input.mode !== 'pallet') return input;
  const p = input.pallet,
    extra = p.toleranceMm ?? 0;
  if (!extra && !p.conservative) return input;
  return {
    ...input,
    pallet: {
      ...p,
      toleranceMm: 0,
      edgeMm: Math.max(p.edgeMm ?? 0, p.conservative ? 10 : 0),
      allowStack: !p.conservative && p.allowStack === true,
    },
    products: input.products.map(b => ({
      ...b,
      originalVolumeMm3: usableVolume(b),
      l: b.l + extra,
      w: b.w + extra,
      h: b.h + extra,
      side: p.conservative ? false : b.side,
    })),
  };
}

function materialize(input, products, slot, selection, left, budget, ci, id, room) {
  const { pallet: p } = input,
    tare = (p.emptyWeightKg ?? 0) * 1000,
    h = p.heightMm ?? 144;
  const columns = [];
  let weight = tare,
    height = h;
  const remaining = left.slice();
  const full = p.allowLooseCargo === false;
  const g0 = products[selection.columns[0].i].weightG;
  const layerLimit = full
    ? Math.floor(Math.min(room, g0 ? (budget - tare + EPS) / g0 : Infinity) / selection.columns.length)
    : Infinity;
  if (layerLimit < 1) return;
  for (const col of selection.columns) {
    const { i, o } = col,
      g = products[i].weightG;
    const n = Math.min(
      room,
      layerLimit,
      col.n,
      remaining[i],
      g ? Math.floor((budget - weight + EPS) / g) : Infinity
    );
    if (n < 1) continue;
    room -= n;
    remaining[i] -= n;
    weight += n * g;
    height = Math.max(height, h + (col.z ?? 0) + n * o.heightMm);
    columns.push({ ...col, n });
  }
  if (!columns.length) return;
  const x0 = slot.x + (slot.l - Math.max(...columns.map(t => t.x + t.o.lengthMm))) / 2;
  const y0 = slot.y + (slot.w - Math.max(...columns.map(t => t.y + t.o.widthMm))) / 2;
  const priorityGroup = products[columns[0].i].priorityGroup,
    boxes = [];
  for (const { i, x, y, n, o, z = 0 } of columns) {
    left[i] -= n;
    for (let level = 0; level < n; level++)
      boxes.push({
        productIndex: i,
        sku: products[i].sku,
        palletId: id,
        priorityGroup,
        containerIndex: ci,
        x: x0 + x,
        y: y0 + y,
        z: slot.z + h + z + level * o.heightMm,
        orientation: o,
      });
  }
  const deck = {
    id,
    containerIndex: ci,
    x: slot.x,
    y: slot.y,
    z: slot.z,
    lengthMm: slot.l,
    widthMm: slot.w,
    heightMm: h,
    totalHeightMm: height,
    totalWeightG: weight,
    emptyWeightG: tare,
    tareWeightKnown: p.emptyWeightKg != null,
    priorityGroup,
    minimumGapMm: p.gap ?? 50,
    rotated: slot.rotated,
    palletTypeId: slot.typeIndex ? 'browser-pallet-' + slot.typeIndex : 'browser-pallet',
    palletTypeIndex: slot.typeIndex,
  };
  return { deck, boxes, columns };
}

function upperSlot(input, products, slot, unit) {
  const { pallet: p, container: c } = input,
    { deck, columns } = unit;
  if (
    !p.allowStack ||
    p.edgeMm ||
    columns.some(col => col.z) ||
    ![p.maxLoadKg, p.maxTopKg, p.emptyWeightKg].every(Number.isFinite)
  )
    return;
  const z = deck.totalHeightMm,
    area = slot.w * slot.l;
  if (
    z + deck.heightMm >= Math.min(c.h, c.doorHeightMm ?? Infinity) ||
    Math.abs(sum(columns.map(t => t.o.lengthMm * t.o.widthMm)) - area) > EPS
  )
    return;
  let capacity = Math.min(
    p.maxTopKg * 1000,
    p.maxLoadKg * 1000 - deck.totalWeightG + deck.emptyWeightG,
    ((c.maxFloorLoadKgM2 ?? Infinity) * area) / 1000 - deck.totalWeightG
  );
  let maxLayers = Infinity;
  for (const { i, o, n } of columns) {
    const product = products[i];
    if (!product.stackable || product.maxTopLoadG == null || Math.abs(n * o.heightMm + deck.heightMm - z) > EPS)
      return;
    maxLayers = Math.min(maxLayers, (product.maxStackLayers ?? Infinity) - n);
    capacity = Math.min(
      capacity,
      ((product.maxTopLoadG - (n - 1) * product.weightG) * area) / (o.lengthMm * o.widthMm)
    );
  }
  if (capacity > deck.emptyWeightG && maxLayers > 0) return { ...slot, z, capacity, maxLayers };
}

function centerLoad(boxes, decks, products, c) {
  // Translate the rigid plan only where an explicit centre limit calls for it.
  for (const [axis, dimension, size, limit] of [
    ['x', 'lengthMm', c.l, c.maxLongitudinalOffsetMm],
    ['y', 'widthMm', c.w, c.maxLateralOffsetMm],
  ]) {
    if (!Number.isFinite(limit) || !decks.length) continue;
    const total = sum(decks.map(d => d.emptyWeightG)) + sum(boxes.map(b => products[b.productIndex].weightG));
    if (!total) continue;
    const moment =
      sum(boxes.map(b => (b[axis] + b.orientation[dimension] / 2) * products[b.productIndex].weightG)) +
      sum(decks.map(d => (d[axis] + d[dimension] / 2) * d.emptyWeightG));
    const delta = size / 2 - moment / total;
    const offset = Math.min(
      size - Math.max(...decks.map(d => d[axis] + d[dimension])),
      Math.max(-Math.min(...decks.map(d => d[axis])), delta - Math.sign(delta) * Math.min(limit, Math.abs(delta)))
    );
    for (const item of [...boxes, ...decks]) item[axis] += offset;
  }
}

function construct(input, products, layout, goal, stack, patterns, stopped, joint, topping, optimizeTop = false) {
  const { container: c, pallet: p } = input,
    left = products.map(b => b.quantity),
    decks = [],
    boxes = [];
  const groups = [...new Set(products.map(b => b.priorityGroup))].sort((a, b) => a - b);
  const stock = inventory(p),
    limit = sum(stock),
    warnings = [];
  const batchLimit = 10000;
  const pure = goal === 'group-sku' || goal === 'min-mixed';
  const nextLayout = remaining => {
    if (remaining.length === 1) return layout;
    const rest = {
      ...p,
      qty: remaining[0],
      alternatives: p.alternatives.map((t, i) => ({ ...t, qty: remaining[i + 1] })),
    };
    return deckLayouts({ ...input, pallet: rest })[0] ?? [];
  };
  // Joint search keeps a single inventory frontier across cabinet boundaries.
  // The alternative per-cabinet search also handles priority walls and upper decks.
  let coordinated;
  if (joint) {
    const slots = [],
      reserved = stock.slice();
    for (let ci = 0; ci < c.quantity && slots.length < limit && !stopped(); ci++) {
      const before = slots.length;
      for (const slot of ci ? nextLayout(reserved) : layout) {
        if (!reserved[slot.typeIndex]) continue;
        const choices = patterns(slot, groups[0], false, false);
        if (choices.length) {
          slots.push({ slot, ci, choices });
          reserved[slot.typeIndex]--;
        }
      }
      if (slots.length === before) break;
    }
    coordinated = allocatePatterns(
      input,
      slots.map(s => s.choices),
      left,
      goal,
      limit,
      stopped
    ).map(({ index, selection }) => ({ ...slots[index], selection }));
  }
  for (let ci = 0; ci < c.quantity && decks.length < limit && left.some(Boolean) && !stopped(); ci++) {
    const first = decks.length,
      firstBox = boxes.length;
    let available = ci && !coordinated ? nextLayout(stock) : layout,
      payload = c.kg * 1000;
    const supplement = unit => {
      if (!topping || !left.some(Boolean)) return;
      const extra = topping.fill(unit.deck, unit.boxes, left, payload, batchLimit - boxes.length, pure);
      for (const b of extra) {
        payload -= products[b.productIndex].weightG;
        boxes.push(b);
      }
    };
    const units = [];
    for (const group of groups) {
      if (stopped() || !available.length || decks.length >= limit) break;
      const pending = () => left.map((n, i) => (products[i].priorityGroup === group ? n : 0));
      if (!pending().some(Boolean)) continue;
      const used = new Set(),
        above = [];
      for (const slots of [available, above]) {
        if (!slots.length || !pending().some(Boolean) || stopped()) break;
        const options = coordinated
          ? coordinated.filter(s => s.ci === ci)
          : slots
              .filter(slot => stock[slot.typeIndex] > 0)
              .map(slot => ({ slot, choices: patterns(slot, group, stack, pure) }))
              .filter(item => item.choices.length);
        const path = coordinated
          ? options.map(({ selection }, index) => ({ index, selection }))
          : allocatePatterns(
              input,
              options.map(v => v.choices),
              pending(),
              goal,
              limit - decks.length,
              stopped
            );
        for (const { index: j, selection } of path) {
          if (boxes.length >= batchLimit || stopped()) break;
          const { slot } = options[j];
          if (!stock[slot.typeIndex]) continue;
          const unit = materialize(
            input,
            products,
            slot,
            selection,
            left,
            Math.min(payload, slot.capacity ?? Infinity),
            ci,
            'pallet-' + ci + '-' + decks.length,
            batchLimit - boxes.length
          );
          if (!unit) continue;
          stock[slot.typeIndex]--;
          used.add(slot);
          decks.push(unit.deck);
          payload -= unit.deck.totalWeightG;
          boxes.push(...unit.boxes);
          if (optimizeTop) supplement(unit);
          else if (topping) units.push(unit);
          if (stack && !slot.z) {
            const upper = upperSlot(input, products, slot, unit);
            if (upper) above.push(upper);
          }
        }
      }
      const wall =
        (input.priorityGroupMode ?? 'virtual-wall') === 'virtual-wall'
          ? Math.max(0, ...[...used].map(s => s.x + s.l))
          : 0;
      available = available.filter(s => s.x >= wall && !used.has(s));
    }
    if (first === decks.length) break;
    for (const unit of units) supplement(unit);
    centerLoad(boxes.slice(firstBox), decks.slice(first), products, c);
    if (boxes.length >= batchLimit && left.some(Boolean)) {
      warnings.push('大批量计算达到单次 10000 箱的逐箱校验上限，余货请分批计算。');
      break;
    }
  }
  const loadedVolumeMm3 = sum(boxes.map(b => usableVolume(input.products[b.productIndex])));
  const loadedWeightG = sum(decks.map(d => d.emptyWeightG)) + sum(boxes.map(b => products[b.productIndex].weightG)),
    containerVolumeMm3 = c.l * c.w * c.h * c.quantity,
    containerPayloadG = c.kg * 1000 * c.quantity;
  return toBrowserResult(
    {
      placements: boxes,
      palletPlacements: decks,
      unloaded: left
        .map((remaining, productIndex) => ({ productIndex, sku: products[productIndex].sku, remaining }))
        .filter(x => x.remaining),
      metrics: {
        loadedVolumeMm3,
        loadedWeightG,
        containerVolumeMm3,
        containerPayloadG,
        volumeRatio: loadedVolumeMm3 / containerVolumeMm3,
        weightRatio: loadedWeightG / containerPayloadG,
        containersUsed: new Set(decks.map(p => p.containerIndex)).size,
      },
      warnings,
    },
    products,
    decks.length,
    input.products.map(p => p.color)
  );
}

export function* palletSearch(input, controls) {
  const { products } = normalizeInput(input),
    { container: c, pallet: p } = input,
    cache = new Map(),
    stopped = controls.stopped;
  const topping = p.topOff?.enabled && !p.allowStack ? topOffPlanner(input, products, stopped) : null;
  const extended = new Map();
  const withTop = (slot, group, stack, pure) => {
    const basic = patterns(slot, group, stack, pure);
    if (!extended.has(basic))
      extended.set(
        basic,
        basic.map(pattern => topping.extend(pattern, slot, pure))
      );
    return extended.get(basic);
  };
  const patterns = (slot, group, stack, pure) => {
    const clearance = Math.min(c.h, c.doorHeightMm ?? Infinity);
    const height =
      Math.min(p.maxH ?? p.h, stack && !slot.z ? clearance / 2 : clearance - slot.z) - (p.heightMm ?? 144);
    const maxWeight = Math.min(
      (p.maxLoadKg ?? 1000) * 1000,
      Math.min(
        c.kg * 1000,
        slot.capacity ?? Infinity,
        ((c.maxFloorLoadKgM2 ?? Infinity) * slot.l * slot.w) / 1000
      ) -
        (p.emptyWeightKg ?? 0) * 1000
    );
    const key = [slot.l, slot.w, group, height, maxWeight, slot.maxLayers, pure].join('/');
    if (!cache.has(key)) {
      const ids = products.flatMap((b, i) => (b.priorityGroup === group && b.quantity > 0 ? [i] : []));
      const settings = pure ? { ...input, pallet: { ...p, packingMode: 'single-sku' } } : input;
      cache.set(key, palletPatterns(settings, products, ids, slot, maxWeight, height, stopped));
    }
    return cache.get(key);
  };
  let attempt = 0;
  const primary = input.optimizationGoal ?? 'complete-order';
  const goals = new Set([primary]);
  if (!['complete-order', 'balanced-volume'].includes(primary)) goals.add('balanced-volume');
  if (!['max-volume', 'min-pallets', 'door-space'].includes(primary)) goals.add('max-volume');
  goals.add('max-count');
  goals.add('proportional');
  const layouts = deckLayouts(input);
  for (const goal of goals) {
    for (const layout of layouts) {
      for (const stack of p.allowStack && goal === primary ? [false, true] : [false]) {
        if (stopped() || attempt >= (controls.maxAttempts ?? 40)) return;
        if (
          !stack &&
          c.quantity > 1 &&
          layout.length <= 80 &&
          products.every(b => b.priorityGroup === products[0].priorityGroup) &&
          !['group-sku', 'min-mixed'].includes(goal) &&
          layout === layouts[0]
        ) {
          const joint = construct(input, products, layout, goal, false, patterns, stopped, true);
          yield { type: 'candidate', result: joint, strategy: 'pallet-joint', attempt: ++attempt };
          if (stopped() || attempt >= (controls.maxAttempts ?? 40)) return;
        }
        const modes = topping
          ? p.allowLooseCargo === false
            ? ['fill', 'base']
            : ['fill', 'joint', 'base']
          : ['base'];
        for (const mode of modes) {
          if (stopped() || attempt >= (controls.maxAttempts ?? 40)) return;
          const optimized = mode === 'joint';
          const result = construct(
            input,
            products,
            layout,
            goal,
            stack,
            optimized ? withTop : patterns,
            stopped,
            false,
            mode === 'base' ? null : topping,
            optimized
          );
          yield {
            type: 'candidate',
            result,
            strategy: optimized
              ? 'pallet-topoff-joint'
              : mode === 'fill'
                ? 'pallet-topoff'
                : stack
                  ? 'pallet-stack'
                  : 'pallet-' + goal,
            attempt: ++attempt,
          };
        }
      }
    }
  }
}

export function palletScore(plan, input) {
  const totals = plan.loadedByProduct,
    count = sum(totals),
    decks = plan.palletPlacements;
  const complete = Number(totals.every((n, i) => n === input.products[i].q));
  const coverage = totals.map((n, i) => (input.products[i].q ? n / input.products[i].q : 1)).sort((a, b) => a - b);
  const kinds = new Map(),
    first = input.products.map(() => 0);
  for (const b of plan.placements) {
    if (!kinds.has(b.palletId)) kinds.set(b.palletId, new Set());
    kinds.get(b.palletId).add(b.productIndex);
    if (!b.containerIndex) first[b.productIndex]++;
  }
  const mixed = [...kinds.values()].filter(s => s.size > 1).length,
    used = plan.metrics.containersUsed;
  const initial = Math.min(1, ...first.map((n, i) => (input.products[i].q ? n / input.products[i].q : 1)));
  const balance = sum(
    plan.metrics.containerDiagnostics.map(
      d => Math.abs(d.lateralCenterOffsetMm ?? 0) + Math.abs(d.longitudinalCenterOffsetMm ?? 0)
    )
  );
  const cube = plan.metrics.loadedVolumeMm3 ?? 0;
  const orderCube = sum(input.products.map(b => usableVolume(b) * b.q));
  const averageCube = orderCube / Math.max(1, sum(input.products.map(b => b.q)));
  const occupied = sum(plan.metrics.containerDiagnostics.map(d => d.occupiedLengthMm));
  const firstVolume = sum(first.map((n, i) => n * usableVolume(input.products[i])));
  const topOff = input.pallet?.topOff?.enabled;
  const handling = topOff ? plan.placements.filter(b => b.topOff).length : 0;
  const base = [complete, complete ? -used : 0],
    tail = [
      -used,
      -decks.length,
      balancedMerit(firstVolume, orderCube, initial, sum(first) * averageCube),
      firstVolume,
      -handling,
      -mixed,
      -balance,
    ];
  switch (input.optimizationGoal) {
    case 'max-volume':
      return [...base, cube, ...coverage, ...tail];
    case 'min-pallets':
      return [complete, complete ? -decks.length : 0, cube, ...tail];
    case 'door-space':
      return [...base, cube, -occupied, ...tail];
    case 'proportional':
      return [...base, ...coverage, count, ...tail];
    case 'max-count':
      return [...base, count, sum(first), totals.filter(Boolean).length, ...tail];
    case 'group-sku':
      return [...base, Number(!mixed), count, -mixed, ...tail];
    case 'min-mixed':
      return [...base, Number(count > 0), -mixed, ...coverage, count, ...tail];
    case 'complete-order':
      // A light-carton limit can make equal fulfilment impossible. Once all
      // lines are represented, use the free headroom for the remaining order.
      if (topOff) return [...base, totals.filter(Boolean).length, cube, ...coverage, ...tail];
      break;
    case 'balanced-volume':
      return [
        complete,
        totals.filter(Boolean).length,
        topOff
          ? cube + 0.1 * (coverage[0] * orderCube - cube)
          : balancedMerit(cube, orderCube, coverage[0], count * averageCube),
        ...coverage,
        ...tail,
      ];
  }
  return [
    ...base,
    totals.filter(Boolean).length,
    balancedMerit(cube, orderCube, coverage[0], count * averageCube),
    ...tail,
    count,
  ];
}
