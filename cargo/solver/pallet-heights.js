import { allowedOrientations, normalizeInput } from './core.js?v=pallet-3';
import { deckLayouts, planningInput } from './pallet-search.js?v=pallet-3';

const EPS = 1e-6;
const fit = (space, side) => Math.floor((space + EPS) / side);

// These are single-SKU full-layer thresholds. Only a new solve can establish
// whether increasing the limit helps the whole order.
export function heightCandidates(input) {
  if (input.mode !== 'pallet' || !input.pallet || !input.container?.quantity) return [];
  const plan = planningInput(input);
  const { pallet: p, container: c } = plan;
  const current = p.maxH ?? p.h,
    base = p.heightMm ?? 144;
  const ceiling = Math.floor(Math.min(c.h, c.doorHeightMm ?? Infinity));
  if (!(ceiling > current && ceiling > base)) return [];
  const margin = 2 * (p.edgeMm ?? 0);
  const faces = new Map();
  for (const layout of deckLayouts(plan))
    for (const slot of layout) faces.set([slot.typeIndex, slot.l, slot.w].join(), slot);

  const choices = [];
  for (const [i, box] of normalizeInput(plan).products.entries()) {
    const orientations = allowedOrientations(box);
    const original = plan.products[i];
    const cube = original.originalVolumeMm3 ?? original.l * original.w * original.h;
    const byTop = box.weightG && box.maxTopLoadG != null ? 1 + fit(box.maxTopLoadG, box.weightG) : Infinity;
    const stack = box.stackable ? Math.min(byTop, box.maxStackLayers ?? Infinity) : 1;
    for (const { l, w, typeIndex } of faces.values()) {
      const gross = Math.min(c.kg * 1000, ((c.maxFloorLoadKgM2 ?? Infinity) * l * w) / 1000);
      const load = Math.min((p.maxLoadKg ?? 1000) * 1000, gross - (p.emptyWeightKg ?? 0) * 1000);
      const stock = Math.min(2000, box.quantity, box.weightG ? fit(load, box.weightG) : Infinity);
      if (load < 0 || !(stock > 0)) continue;
      const grids = [];
      let baseline = 0;
      for (const o of orientations) {
        const perLayer = fit(l - margin, o.lengthMm) * fit(w - margin, o.widthMm);
        if (!perLayer || perLayer > stock) continue;
        const layers = Math.min(stack, fit(ceiling - base, o.heightMm), Math.floor(stock / perLayer));
        const now = Math.min(layers, fit(current - base, o.heightMm));
        baseline = Math.max(baseline, now * perLayer);
        grids.push({ perLayer, layers, h: o.heightMm });
      }
      for (const { perLayer, layers: limit, h } of grids) {
        const first = Math.floor(baseline / perLayer) + 1;
        if (first > limit) continue;
        for (const layers of new Set([first, limit])) {
          const maxH = Math.ceil(base + h * layers - EPS);
          if (!(maxH > current && maxH <= ceiling)) continue;
          const extra = layers * perLayer - baseline;
          const ratio = extra / Math.max(1, baseline);
          choices.push({
            i,
            ratio,
            gain: extra * cube,
            first: layers === first,
            maxH,
            sku: box.sku,
            layers,
            perLayer,
            typeIndex,
          });
        }
      }
    }
  }
  // Give each line one trial before offering higher limits for the same line.
  choices.sort((a, b) => b.ratio - a.ratio || b.gain - a.gain || a.maxH - b.maxH);
  const result = new Map(),
    seen = new Set();
  for (const repeat of [false, true]) {
    for (const { i, first, maxH, sku, layers, perLayer, typeIndex } of choices) {
      if (result.has(maxH) || (!repeat && (!first || seen.has(i)))) continue;
      seen.add(i);
      result.set(maxH, { maxH, sku, layers, perLayer, typeIndex });
      if (result.size === 5) return [...result.values()];
    }
  }
  return [...result.values()];
}
