const EPS = 1e-6;

// A short top carton can span several columns of the same SKU. The supporting
// columns form a complete rectangle and must be consumed before the top carton.
export function* bridgedColumns(tiles, products, L, W, height, maxWeight, maxLayers) {
  for (const base of tiles) {
    const { i, n, o } = base,
      p = products[i];
    const z = n * o.heightMm;
    if (!p.stackable || n >= Math.min(maxLayers ?? Infinity, p.maxStackLayers ?? Infinity)) continue;
    for (const top of tiles) {
      if (top.i !== i || z + top.o.heightMm > height + EPS) continue;
      const nx = Math.ceil((top.o.lengthMm - EPS) / o.lengthMm);
      const ny = Math.ceil((top.o.widthMm - EPS) / o.widthMm);
      const l = nx * o.lengthMm,
        w = ny * o.widthMm,
        count = nx * ny * n + 1;
      if (
        nx * ny < 2 ||
        l > L + EPS ||
        w > W + EPS ||
        count > Math.min(2000, p.quantity) ||
        count * p.weightG > maxWeight + EPS
      )
        continue;
      // The corner support receives the largest area share of the top load.
      const fraction = Math.min(1, o.lengthMm / top.o.lengthMm) * Math.min(1, o.widthMm / top.o.widthMm);
      if (p.maxTopLoadG != null && (n - 1 + fraction) * p.weightG > p.maxTopLoadG + EPS) continue;
      const columns = [];
      for (let j = 0; j < nx * ny; j++)
        columns.push({ ...base, x: (j % nx) * o.lengthMm, y: Math.floor(j / nx) * o.widthMm });
      columns.push({ ...top, z, n: 1 });
      yield { i, l, w, count, columns };
    }
  }
}

// Opposing arms in a pinwheel need not be equal. Try one- and two-column
// cuts; turning the whole layout 180 degrees lets us drop reversed pairs.
function armPairs(tiles, key, limit, half) {
  const widths = new Set(tiles.flatMap(t => [t.o[key], 2 * t.o[key]]));
  const pairs = [];
  for (const a of widths)
    for (const b of widths) if (a + b <= limit + EPS && (!half || a <= b)) pairs.push([a, b]);
  return pairs;
}

// Fill each disjoint arm with the densest aligned stack grid. Unlike a straight
// cut, this leaves a fifth rectangle in the centre for another orientation.
export function* pinwheels(tiles, products, L, W, maxWeight, mixed, stopped) {
  const groups = mixed ? [tiles] : [...new Set(tiles.map(t => t.i))].map(i => tiles.filter(t => t.i === i));
  let checks = 0;
  const seen = new Set();
  for (const group of groups) {
    const cache = new Map();
    function grid(l, w) {
      const key = l + '/' + w;
      if (cache.has(key)) return cache.get(key);
      let best,
        volume = 0;
      for (const t of group) {
        const { lengthMm: dx, widthMm: dy, heightMm: dz } = t.o;
        const nx = Math.floor((l + EPS) / dx),
          cells = nx * Math.floor((w + EPS) / dy);
        const count = cells * t.n,
          value = count * dx * dy * dz;
        if (value > volume && count <= 2000 && count * products[t.i].weightG <= maxWeight + EPS) {
          volume = value;
          best = { t, nx, cells, count };
        }
      }
      cache.set(key, best);
      return best;
    }
    const xs = armPairs(group, 'lengthMm', L, true),
      ys = armPairs(group, 'widthMm', W, false);
    for (const [a, b] of xs) {
      if (stopped()) return;
      for (const [c, d] of ys) {
        if (++checks > 16000 || seen.size >= 160 || (checks % 128 === 0 && stopped())) return;
        const left = grid(a, W - c),
          top = grid(L - a, d),
          right = grid(b, W - d),
          bottom = grid(L - b, c);
        if (!left || !top || !right || !bottom) continue;
        const cells = [left, top, right, bottom];
        const center = grid(L - a - b, W - c - d);
        if (center) cells.push(center);
        const counts = products.map(() => 0);
        let weight = 0,
          size = 0;
        for (const { t, count } of cells) {
          counts[t.i] += count;
          weight += products[t.i].weightG * count;
          size += count;
        }
        if (size > 2000 || weight > maxWeight + EPS || seen.has(counts.join())) continue;
        seen.add(counts.join());
        const origins = [
          [0, 0],
          [a, 0],
          [L - b, d],
          [0, W - c],
          [a, d],
        ];
        const columns = [];
        for (const [index, { t, nx, cells: n }] of cells.entries()) {
          const [x, y] = origins[index];
          for (let j = 0; j < n; j++)
            columns.push({ ...t, x: x + (j % nx) * t.o.lengthMm, y: y + Math.floor(j / nx) * t.o.widthMm });
        }
        yield { columns, counts };
      }
    }
  }
}
