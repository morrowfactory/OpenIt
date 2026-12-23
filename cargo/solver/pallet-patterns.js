import { allowedOrientations } from './core.js?v=pallet-2';
import { bridgedColumns, pinwheels } from './pallet-interlock.js?v=pallet-2';

const EPS = 1e-6;
const sum = values => values.reduce((a, b) => a + b, 0);
const pattern = (columns, counts) => ({ columns, counts, size: sum(counts), kinds: counts.filter(Boolean).length });

// Each column has its own full-height limit and a constant footprint. Cutting
// the remaining rectangle in either direction lets shorter rows be backfilled.
export function palletPatterns(input, products, ids, slot, maxWeight, height, stopped) {
  const pallet = input.pallet,
    edge = pallet.edgeMm ?? 0;
  const L = slot.l - 2 * edge,
    W = slot.w - 2 * edge;
  const tiles = [],
    grids = [],
    full = pallet.allowLooseCargo === false;
  const mixed = !full && pallet.packingMode !== 'single-sku';
  for (const i of ids) {
    const p = products[i];
    for (const o of allowedOrientations(p)) {
      const dx = o.lengthMm,
        dy = o.widthMm;
      const nx = Math.floor((L + EPS) / dx),
        ny = Math.floor((W + EPS) / dy);
      if (nx < 1 || ny < 1 || stopped()) continue;
      const byWeight = p.weightG ? Math.floor((maxWeight + EPS) / p.weightG) : Infinity;
      const byTop =
        p.weightG && p.maxTopLoadG != null ? 1 + Math.floor((p.maxTopLoadG + EPS) / p.weightG) : Infinity;
      const layers = Math.min(
        Math.floor((height + EPS) / o.heightMm),
        p.stackable ? (p.maxStackLayers ?? Infinity) : 1,
        byTop,
        slot.maxLayers ?? Infinity
      );
      let n = Math.min(p.quantity, byWeight, layers, 2000);
      if (n < 1) continue;
      const tile = { i, x: 0, y: 0, o, n };
      tiles.push(tile);
      const cells = nx * ny,
        limit = Math.min(2000, byWeight, p.quantity);
      if (full) n = Math.min(layers, Math.floor(limit / cells));
      if (!n) continue;
      const columns = [];
      let left = Math.min(cells * n, limit);
      for (let j = 0; j < cells && left; j++) {
        const count = Math.min(n, left);
        columns.push({ ...tile, x: (j % nx) * dx, y: Math.floor(j / nx) * dy, n: count });
        left -= count;
      }
      grids.push(
        pattern(
          columns,
          products.map((_, j) => (j === i ? Math.min(cells * n, limit) : 0))
        )
      );
    }
  }
  const collect = list => {
    const kept = [];
    for (const p of list.sort((a, b) => b.size - a.size)) {
      if (!kept.some(other => p.counts.every((n, i) => n <= other.counts[i]))) kept.push(p);
    }
    return kept;
  };
  const basic = collect(grids);
  if (full) return grids;
  if (!tiles.length || tiles.length > 36) return basic;

  // Restrict cuts to sums of actual box sides. Dense tiny cartons still
  // have the grid candidates even when the cutting search reaches its cap.
  function spans(key, limit) {
    const values = new Set([0]);
    for (let depth = 0; depth < 8; depth++) {
      const size = values.size;
      for (const offset of [...values])
        for (const t of tiles) {
          const end = offset + t.o[key];
          if (end <= limit + EPS && values.size < 64) values.add(end);
        }
      if (size === values.size) break;
    }
    return [...values].sort((a, b) => a - b);
  }
  const xs = spans('lengthMm', L),
    ys = spans('widthMm', W);
  const fit = (values, length) => values.findLast(n => n <= length + EPS);
  const bridges = [...bridgedColumns(tiles, products, L, W, height, maxWeight, slot.maxLayers)];
  const memo = new Map();
  let checks = 0;
  function cut(l, w) {
    if (!l || !w || stopped() || checks > 90000) return [];
    const key = l + '/' + w;
    if (memo.has(key)) return memo.get(key);
    const variants = new Map();
    for (const t of tiles)
      if (t.o.lengthMm <= l + EPS && t.o.widthMm <= w + EPS) {
        const counts = products.map((_, i) => (i === t.i ? t.n : 0));
        variants.set(counts.join(), pattern([t], counts));
      }
    for (const b of bridges)
      if (b.l <= l + EPS && b.w <= w + EPS) {
        const counts = products.map((_, i) => (i === b.i ? b.count : 0));
        if (!variants.has(counts.join())) variants.set(counts.join(), pattern(b.columns, counts));
      }
    outer: for (const along of [true, false]) {
      const size = along ? l : w,
        values = along ? xs : ys;
      for (const d of values.slice(1)) {
        if (d * 2 > size + EPS || checks > 90000 || stopped()) break;
        const tail = fit(values, size - d);
        const left = along ? cut(d, w) : cut(l, d);
        const right = along ? cut(tail, w) : cut(l, tail);
        for (const a of left)
          for (const b of right) {
            if (++checks > 90000 || variants.size >= 480 || stopped()) break outer;
            if (!mixed && a.columns[0].i !== b.columns[0].i) continue;
            const counts = a.counts.map((v, i) => v + b.counts[i]);
            if (variants.has(counts.join()) || a.size + b.size > 2000) continue;
            let load = counts.reduce((s, v, i) => s + v * products[i].weightG, 0);
            if (
              load > maxWeight + EPS &&
              (a.columns.length + b.columns.length > 2 || a.columns[0].i === b.columns[0].i)
            )
              continue;
            const columns = a.columns.concat(
              b.columns.map(t => ({ ...t, x: t.x + (along ? d : 0), y: t.y + (along ? 0 : d) }))
            );
            // A pair of full columns may be overweight even when shorter
            // columns of both products are feasible on the same deck.
            if (load > maxWeight + EPS) {
              columns[0] = { ...columns[0] };
              while (load > maxWeight + EPS) {
                const [x, y] = columns;
                const column =
                  y.n <= 1 || (x.n > 1 && x.n / products[x.i].quantity >= y.n / products[y.i].quantity) ? x : y;
                if (column.n <= 1) break;
                counts[column.i]--;
                column.n--;
                load -= products[column.i].weightG;
              }
            }
            if (load <= maxWeight + EPS) variants.set(counts.join(), pattern(columns, counts));
          }
      }
    }
    const result = collect([...variants.values()]).slice(0, 80);
    memo.set(key, result);
    return result;
  }
  const candidates = cut(xs.at(-1), ys.at(-1));
  for (const { columns, counts } of pinwheels(tiles, products, L, W, maxWeight, mixed, stopped))
    candidates.push(pattern(columns, counts));
  // Retain pure alternatives even if a mixed pattern dominates their counts.
  return [
    ...basic,
    ...collect(candidates).filter(p => p.kinds > 1 || !basic.some(g => p.counts.every((n, i) => n <= g.counts[i]))),
  ];
}

// Bound the frontier at each pallet. Equal inventory states share one path;
// the alternatives differ by dispatch objective, not a random seed.
export function allocatePatterns(input, slots, remaining, goal, limit, stopped) {
  const focus = remaining
    .map((n, i) => (n && slots.some(set => set.some(p => p.counts[i])) ? i : -1))
    .filter(i => i >= 0);
  if (!focus.length) return [];
  const full = input.pallet.allowLooseCargo === false;
  const byCount = goal === 'max-count',
    pure = goal === 'group-sku' || goal === 'min-mixed';
  const cubes = input.products.map(b => b.originalVolumeMm3 ?? b.l * b.w * b.h);
  const orderCube = remaining.reduce((s, n, i) => s + n * cubes[i], 0);
  const averageCube = orderCube / sum(remaining);
  const volumeFirst = goal === 'max-volume' || goal === 'min-pallets' || goal === 'door-space';
  const balanced = goal === 'balanced-volume' || goal === 'complete-order';
  const breadth = Math.min(
    440,
    Math.max(8, Math.floor(350000 / (slots.length * Math.max(1, ...slots.map(a => a.length)))))
  );
  let states = [{ counts: remaining.map(() => 0), path: [], mixed: 0, total: 0, kinds: 0, coverage: 0 }];
  for (const [index, choices] of slots.entries()) {
    if (stopped()) break;
    const next = new Map();
    for (const s of states) {
      let advanced = false;
      if (s.path.length < limit)
        for (let p of choices) {
          if (goal === 'group-sku' && p.kinds > 1) continue;
          if (full) {
            const i = p.columns[0].i;
            const n = Math.floor((remaining[i] - s.counts[i]) / p.columns.length);
            if (!n) continue;
            if (n < p.columns[0].n)
              p = pattern(
                p.columns.map(c => ({ ...c, n })),
                p.counts.map(v => (v ? n * p.columns.length : 0))
              );
          }
          const counts = s.counts.map((n, i) => Math.min(remaining[i], n + p.counts[i]));
          const total = sum(counts);
          if (total === s.total || (full && total < s.total + p.size)) continue;
          advanced = true;
          const key = counts.join(),
            mixed = s.mixed + Number(p.kinds > 1);
          if (next.has(key) && (!pure || next.get(key).mixed <= mixed)) continue;
          const coverage = Math.min(...focus.map(i => counts[i] / remaining[i]));
          const kinds = focus.filter(i => counts[i]).length;
          const cube = counts.reduce((s, n, i) => s + n * cubes[i], 0);
          // Penalize under-served lines while keeping dense patterns on the frontier.
          const merit = balancedMerit(cube, orderCube, coverage, total * averageCube);
          next.set(key, {
            counts,
            path: [...s.path, { index, selection: p }],
            total,
            coverage,
            kinds,
            mixed,
            cube,
            merit,
          });
        }
      if (!advanced && !next.has(s.counts.join())) next.set(s.counts.join(), s);
    }
    if (!next.size) break;
    states = [...next.values()]
      .sort((a, b) => {
        if (byCount) return b.total - a.total || b.kinds - a.kinds;
        if (volumeFirst) return b.cube - a.cube || b.coverage - a.coverage;
        if (balanced) return b.merit - a.merit || b.total - a.total;
        if (pure)
          return (
            (b.coverage === 1) - (a.coverage === 1) ||
            a.mixed - b.mixed ||
            (goal === 'min-mixed' ? b.coverage - a.coverage : 0) ||
            b.total - a.total
          );
        return b.coverage - a.coverage || b.total - a.total || a.mixed - b.mixed;
      })
      .slice(0, breadth);
    if (states[0].coverage === 1 || states.every(s => s.path.length === limit)) break;
  }
  return states[0].path;
}

// Allow rounding near proportional fulfilment, then charge for lagging SKUs.
// A small count bonus breaks near-ties between dense plans.
export function balancedMerit(cube, orderCube, coverage, equivalentCube) {
  return cube + 0.1 * equivalentCube - Math.max(0, 0.97 * cube - coverage * orderCube);
}
