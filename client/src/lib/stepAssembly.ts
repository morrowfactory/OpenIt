// Keep each solid's paths to the assembly roots. OCCT applies the original
// placements. Only simple solid BREP assemblies are split.
const invalid = "无法完整生成装配体，请尝试导出较小的子装配体。";

export function splitAssembly(bytes: Uint8Array, limit = 5 * 1024 * 1024) {
  // Do not re-encode binary, non-ASCII, commented or multi-section input.
  // Leave a BOM visible to the ASCII check. Avoid a JS callback per byte.
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  if (/[^\x00-\x7f]/.test(text)) return;
  const start = text.indexOf("DATA;") + 5;
  if (start < 5 || text.includes("/*") || text.includes("DATA;", start)) return;
  const header = text.slice(0, start);
  const records = new Map<number, string>();
  const solids = new Map<number, number[]>();
  const roots: number[] = [];
  const shapes: number[] = [];
  const assemblies = new Map<number, number[]>();
  const products = new Map<number, number>();
  const used = new Set<number>();
  const references = (line: string) =>
    (line.slice(line.indexOf("=") + 1).replace(/'[^']*'/g, "").match(/#\d+/g) || [])
      .map(ref => Number(ref.slice(1)));
  const type = (id: number) => records.get(id)?.match(/=\s*(\w+)/)?.[1];
  const pattern = /#(\d+)\s*=\s*([A-Z0-9_]*)\s*\((?:[^;']|'[^']*')*\)\s*;/g;
  pattern.lastIndex = start;
  let end = start;
  for (let match; (match = pattern.exec(text)); ) {
    if (text.slice(end, match.index).trim()) return;
    end = pattern.lastIndex;
    const id = Number(match[1]);
    const kind = match[2];
    if (!Number.isSafeInteger(id) || records.has(id)) return;
    records.set(id, match[0]);
    if (kind === "ADVANCED_BREP_SHAPE_REPRESENTATION") solids.set(id, references(match[0]));
    else if (kind === "SHAPE_REPRESENTATION") shapes.push(id);
    else if (kind === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
      const [parent, child] = references(match[0]);
      if (!parent || !child) return;
      if (!assemblies.has(parent)) assemblies.set(parent, []);
      assemblies.get(parent)!.push(child);
      used.add(child);
    } else if (["SHAPE_DEFINITION_REPRESENTATION", "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION",
      "APPLICATION_PROTOCOL_DEFINITION"].includes(kind)) roots.push(id);
    else if (kind.endsWith("_SHAPE_REPRESENTATION")) return;
  }
  if (!/^ENDSEC;\s*END-ISO-10303-21;$/.test(text.slice(end).trim()) ||
      solids.size < 2 || !assemblies.size) return;

  // Verify that every drawable item belongs to a known leaf, and count
  // occurrences independently so a partial or empty import never looks complete.
  for (const id of shapes) {
    if (references(records.get(id)!).slice(0, -1).some(x => type(x) !== "AXIS2_PLACEMENT_3D")) return;
  }
  for (const refs of solids.values()) {
    if (refs.length < 3 || type(refs[0]) !== "AXIS2_PLACEMENT_3D" ||
        refs.slice(1, -1).some(x => type(x) !== "MANIFOLD_SOLID_BREP")) return;
  }
  const rootRep = new Map<number, number>();
  for (const id of roots) {
    if (type(id) !== "SHAPE_DEFINITION_REPRESENTATION") continue;
    const [shape, rep] = references(records.get(id)!);
    if (type(shape) !== "PRODUCT_DEFINITION_SHAPE") return;
    const product = references(records.get(shape)!).at(-1);
    if (!product || products.has(product)) return;
    products.set(product, rep);
    rootRep.set(id, rep);
  }
  // Keep unknown links rather than guessing at their placement.
  for (const id of roots) {
    if (type(id) !== "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION") continue;
    const shape = references(records.get(id)!)[1];
    if (type(shape) !== "PRODUCT_DEFINITION_SHAPE") continue;
    const usage = references(records.get(shape)!).at(-1);
    if (!usage || type(usage) !== "NEXT_ASSEMBLY_USAGE_OCCURRENCE") continue;
    const child = references(records.get(usage)!)[1];
    const rep = products.get(child);
    if (rep) rootRep.set(id, rep);
  }
  function activeRoots(active: Set<number>) {
    const enabled = new Set(active);
    for (let size = -1; size !== enabled.size;) {
      size = enabled.size;
      for (const [parent, children] of assemblies) {
        if (children.some(child => enabled.has(products.get(child)!))) enabled.add(products.get(parent)!);
      }
    }
    return roots.filter(id => !rootRep.has(id) || enabled.has(rootRep.get(id)!));
  }
  const count = new Map<number, number>();
  const pending = [...products.keys()].filter(id => !used.has(id));
  let visits = 0;
  while (pending.length) {
    const product = pending.pop()!;
    const rep = products.get(product);
    if (!rep || ++visits > 100000) return;
    count.set(rep, (count.get(rep) || 0) + 1);
    for (const child of assemblies.get(product) || []) pending.push(child);
  }
  if (count.size !== products.size || [...solids.keys()].some(id => !count.has(id))) return;

  // Select records by reference, not file order. Large parts get their own
  // pass. Presentation-only entities are omitted in this geometry preview.
  function collect(ids: number[], active: Set<number>) {
    const lines = new Map<number, string>();
    let size = 0;
    const stack = [...ids];
    while (stack.length) {
      const id = stack.pop()!;
      if (lines.has(id)) continue;
      let line = records.get(id);
      if (!line) throw new Error(invalid);
      const refs = solids.get(id);
      if (refs && !active.has(id)) {
        line = "#" + id + "=SHAPE_REPRESENTATION('',(#" + refs[0] + "),#" + refs.at(-1) + ");";
      }
      lines.set(id, line);
      size += line.length;
      if (line.indexOf("#", 1) !== -1) {
        for (const ref of references(line)) stack.push(ref);
      }
    }
    return { lines, size };
  }
  const batches: Set<number>[] = [];
  let size = 0;
  for (const id of solids.keys()) {
    const weight = collect([id], new Set([id])).size;
    if (!batches.length || size + weight > limit) {
      batches.push(new Set());
      size = 0;
    }
    batches.at(-1)!.add(id);
    size += weight;
  }
  if (batches.length < 2) return;
  return batches.map(active => ({
    expected: [...active].reduce((sum, id) => sum + count.get(id)! * (solids.get(id)!.length - 2), 0),
    read() {
      const { lines } = collect(activeRoots(active), active);
      return new TextEncoder().encode([header, ...lines.values(), "ENDSEC;\nEND-ISO-10303-21;"].join("\n"));
    },
  }));
}
