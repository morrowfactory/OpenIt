const EPS = 1e-6;
const fit = (length, side, gap) => Math.floor((length + gap + EPS) / (side + gap));
const byPosition = (a, b) => a.x - b.x || a.y - b.y;

// Entry is evaluated on the final short/long face, independently of carton rotation.
function faces(spec, typeIndex, p, c) {
  if (2 * (p.edgeMm ?? 0) >= Math.min(spec.l, spec.w)) return [null, null];
  return [[spec.l, spec.w], [spec.w, spec.l]].map(([l, w], r) => {
    const n = fit(c.l, l, p.gap ?? 50);
    if (!(l > 0 && w > 0 && n > 0) || (r && l === w) || w > Math.min(c.w, c.doorWidthMm ?? Infinity) ||
        (p.forkEntry === 'short' && w > l) || (p.forkEntry === 'long' && w < l)) return null;
    return { l, w, n, typeIndex, rotated: !!r };
  });
}

function singleLayouts([a, b], c, gap, limit) {
  const layouts = [];
  const maxA = a ? Math.min(limit, fit(c.w, a.w, gap)) : 0;
  for (let i = 0; i <= maxA; i++) {
    const widthA = i * ((a?.w ?? 0) + gap);
    const j = b ? Math.min(limit - i, fit(c.w - widthA, b.w, gap)) : 0;
    if ((!i && !j) || (i && !j && i < maxA)) continue;
    layouts.push({ i, j, capacity: i * (a?.n ?? 0) + j * (b?.n ?? 0), width: widthA + j * ((b?.w ?? 0) + gap) - gap });
  }
  if (maxA && !layouts.some(o => o.i === maxA && !o.j))
    layouts.push({ i: maxA, j: 0, capacity: maxA * a.n, width: maxA * (a.w + gap) - gap });
  layouts.sort((x, y) => y.capacity - x.capacity || y.width - x.width);
  return layouts.filter((layout, i) => i < 4 || !layout.i || !layout.j).map(({ i, j, width }) => {
    const lanes = [...Array(i).fill(a), ...Array(j).fill(b)], slots = [];
    let y = (c.w - width) / 2;
    for (const lane of lanes) {
      for (let k = 0; k < Math.min(lane.n, limit) && slots.length < 4000; k++)
        slots.push({ ...lane, x: k * (lane.l + gap), y, z: 0 });
      y += lane.w + gap;
    }
    return slots.sort(byPosition);
  });
}

// Seed two lanes side by side, or two different decks in a single lane.
// Keep lanes disjoint and use up leftover stock in shorter, narrower positions.
function mixedLayout(a, b, sideBySide, choices, stock, c, gap) {
  const lanes = sideBySide ? [[a], [b]] : [[a, b]];
  const left = stock.slice(), slots = [];
  left[a.typeIndex]--;
  left[b.typeIndex]--;
  const order = [...choices].sort((x, y) => y.w - x.w || y.l - x.l);
  let y = 0;
  for (let i = 0; i < lanes.length; i++) {
    const seeds = lanes[i];
    const width = Math.max(...seeds.map(s => s.w));
    let x = 0;
    const place = d => {
      slots.push({ ...d, x, y: y + (width - d.w) / 2, z: 0 });
      x += d.l + gap;
    };
    for (const d of seeds) place(d);
    while (slots.length < 2000) {
      const next = order.find(d => left[d.typeIndex] > 0 && d.w <= width && x + d.l <= c.l + EPS);
      if (!next) break;
      left[next.typeIndex]--;
      place(next);
    }
    y += width + gap;
    if (i === lanes.length - 1 && slots.length < 2000) {
      const next = order.find(d => left[d.typeIndex] > 0 && y + d.w <= c.w + EPS);
      if (next) {
        left[next.typeIndex]--;
        lanes.push([next]);
      }
    }
  }
  const offset = (c.w - y + gap) / 2;
  for (const slot of slots) slot.y += offset;
  return slots.sort(byPosition);
}

export function deckLayouts({ pallet: p, container: c }) {
  const types = [p, ...(p.alternatives ?? [])], gap = p.gap ?? 50;
  const stock = types.map(t => Math.max(0, Math.min(2000, Math.floor(t.qty ?? 2000))));
  const options = types.map((t, i) => faces(t, i, p, c));
  if (types.length === 1) return singleLayouts(options[0], c, gap, stock[0]);

  const pure = options.map((pair, i) => singleLayouts(pair, c, gap, stock[i]).map(row => row.slice(0, stock[i])));
  const choices = options.flat().filter(d => d && stock[d.typeIndex] > 0);
  const mixed = new Map();
  for (const a of choices) for (const b of choices) {
    if (a.typeIndex === b.typeIndex) continue;
    for (const sideBySide of [true, false]) {
      if (sideBySide ? a.w + b.w + gap > c.w : a.l + b.l + gap > c.l) continue;
      const slots = mixedLayout(a, b, sideBySide, choices, stock, c, gap);
      const key = slots.map(s => s.typeIndex * 2 + Number(s.rotated)).join(',');
      const end = Math.max(...slots.map(s => s.x + s.l));
      if (mixed.has(key) && mixed.get(key).end <= end) continue;
      mixed.set(key, { slots, end, area: slots.reduce((area, s) => area + s.l * s.w, 0) });
    }
  }
  const best = [...mixed.values()].sort((a, b) => b.area - a.area || a.end - b.end);
  const diverse = new Map();
  for (const {slots} of best) {
    const key = types.map((_, i) => slots.filter(s => s.typeIndex === i).length).join(',');
    if (!diverse.has(key)) diverse.set(key, slots);
    if (diverse.size === 3) break;
  }
  // Visit a pure plan for every size before exploring more permutations.
  const first = pure.filter(rows => rows.length).map(rows => rows[0]);
  const initial = [...diverse.values()];
  const other = best.map(v => v.slots).filter(slots => !initial.includes(slots));
  return [...initial, ...first, ...other.slice(0, 6 - initial.length), ...pure.flatMap(rows => rows.slice(1))];
}
