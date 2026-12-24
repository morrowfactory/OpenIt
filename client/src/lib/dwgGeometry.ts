import type {
  DwgDatabase,
  DwgEntity,
  DwgInsertEntity,
  DwgMeshEntity,
  DwgModelerGeometryEntity,
  DwgPoint3D,
  DwgPolyline2dEntity,
  Dwg3dFaceEntity,
} from "@mlightcad/libredwg-web";
import {
  acdbDecodeAcisModel,
  acdbExtractAcisGeometry,
  acdbTessellateAcisGeometry,
  acdbAcisEdgeParamBounds,
  acdbSampleAcisEllipseArc,
  acdbSampleAcisIntcurveSpline,
  acdbAcisWireframeSegmentsFromSatText,
  type AcDbAcisEdge,
  type AcDbAcisModel,
  type AcDbAcisVec3,
} from "@dwg-acis";
import { Box3, Color, Matrix4, ShapeUtils, Vector2, Vector3 } from "three";
import type { ParsedMeshData } from "../components/ThreeViewer";
import { readDwgAcDs } from "./dwgAcDs";

type Point = AcDbAcisVec3;
const xyz = (p: DwgPoint3D): Point => [p.x, p.y, p.z];
const origin = { x: 0, y: 0, z: 0 };
const maxTriangles = 2_000_000;

export interface DwgPreview {
  mesh: ParsedMeshData;
  partial: boolean;
  entities: number;
  startIn3d: boolean;
}

class Geometry {
  positions: number[] = [];
  indices: number[] = [];
  lines: number[] = [];
  partial = false;

  triangle(a: number, b: number, c: number) {
    const n = this.positions.length / 3;
    if (![a, b, c].every(i => Number.isInteger(i) && i >= 0 && i < n)) {
      this.partial = true;
      return;
    }
    if (this.indices.length >= maxTriangles * 3) throw Error("DWG mesh limit");
    if (a !== b && b !== c && a !== c) this.indices.push(a, b, c);
  }

  // Project a closed boundary onto its dominant plane for triangulation.
  // Preserve the original 3D positions and never bridge an open loop.
  polygon(points: Point[], holes: Point[][] = []) {
    if (points.length < 3 || points.length > 2048) return;
    const normal = new Vector3();
    for (let i = 0; i < points.length; i++) {
      const a = points[i],
        b = points[(i + 1) % points.length];
      normal.x += (a[1] - b[1]) * (a[2] + b[2]);
      normal.y += (a[2] - b[2]) * (a[0] + b[0]);
      normal.z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const abs = normal.toArray().map(Math.abs);
    const axis = abs.indexOf(Math.max(...abs));
    const project = (loop: Point[]) =>
      loop.map(p => new Vector2(p[(axis + 1) % 3], p[(axis + 2) % 3]));
    const projected = project(points);
    const cutouts = holes.map(project);
    const faces = ShapeUtils.triangulateShape(projected, cutouts);
    if (!faces.length) return;
    const start = this.positions.length / 3;
    for (const p of points) this.positions.push(...p);
    for (const hole of holes) for (const p of hole) this.positions.push(...p);
    for (const [a, b, c] of faces)
      this.triangle(start + a, start + b, start + c);
  }
}

function near(a: Point, b: Point) {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-5;
}

// Only draw sampled curves that meet the original edge vertices. Untrimmed
// spline control points may lie far outside the model and break zoom-to-fit.
function sampleEdge(model: AcDbAcisModel, edge: AcDbAcisEdge) {
  const { curve, start, end } = edge;
  if (!start || !end) return;
  const bounds = acdbAcisEdgeParamBounds(model.nodes[edge.nodeIndex]);
  let samples: Point[] | null = null;
  if (bounds && curve?.kind === "ellipse")
    samples = acdbSampleAcisEllipseArc(curve, ...bounds, 24);
  if (bounds && curve?.kind === "intcurve")
    samples = acdbSampleAcisIntcurveSpline(curve, ...bounds, 12);
  if (samples?.length && near(samples[0], end)) samples.reverse();
  if (
    !samples ||
    samples.length < 2 ||
    !near(samples[0], start) ||
    !near(samples[samples.length - 1], end)
  )
    return [start, end];
  return samples;
}

// Some trimmed freeform faces are not covered by analytic tessellation.
// Follow connected coedges in order, respecting curve and coedge direction.
function boundary(
  model: AcDbAcisModel,
  loop: number,
  edges: Map<number, AcDbAcisEdge>
) {
  const first = model.nodes[loop]?.refs.find(r => r?.type === "coedge");
  if (!first) return;
  let node = first;
  const points: Point[] = [];
  do {
    const ref = node.refs.find(r => r?.type === "edge");
    const edge = ref && edges.get(ref.index);
    if (!ref || !edge?.start || !edge.end) return;
    const samples = sampleEdge(model, edge);
    if (!samples) return;
    // A coedge's first neighbour is its predecessor. Traverse the loop backwards.
    if (
      node.record.tokens.find(t => typeof t.value === "boolean")?.value !==
      false
    )
      samples.reverse();
    const last = points.at(-1);
    if (last && !near(last, samples[0])) {
      samples.reverse();
      if (!near(last, samples[0])) return;
    }
    points.push(...samples.slice(last ? 1 : 0));
    const next = node.refs.find(
      r => r?.type === "coedge" && r.refs.includes(model.nodes[loop])
    );
    if (!next || points.length > 2048) return;
    node = next;
  } while (node !== first);
  if (points.length > 3 && near(points[0], points[points.length - 1]))
    return points.slice(0, -1);
}

function solids(
  out: Geometry,
  e: DwgModelerGeometryEntity,
  bytes?: Uint8Array
) {
  const model = bytes && acdbDecodeAcisModel(bytes);
  if (!model) {
    out.partial = true;
    if (e.data)
      out.lines = Array.from(
        acdbAcisWireframeSegmentsFromSatText(e.data) ?? []
      );
    return;
  }
  const { triangles, diagnostics } = acdbTessellateAcisGeometry(model, {
    segments: 24,
  });
  for (const face of triangles) {
    const start = out.positions.length / 3;
    for (const p of face.positions) out.positions.push(...p);
    for (const [a, b, c] of face.triangles)
      out.triangle(start + a, start + b, start + c);
  }
  if (!diagnostics.length && triangles.length) return;
  out.partial = true;
  const g = acdbExtractAcisGeometry(model);
  const edges = new Map(g.edges.map(edge => [edge.nodeIndex, edge]));
  const skipped = new Set(
    diagnostics.map(note => Number(/^face#(\d+):/.exec(note)?.[1]))
  );
  for (const face of g.faces) {
    if (
      !face.loops.length ||
      face.loops.length > 32 ||
      !skipped.has(face.nodeIndex)
    )
      continue;
    const rings = face.loops.map(loop =>
      boundary(model, loop.nodeIndex, edges)
    );
    if (!rings.every((ring): ring is Point[] => !!ring)) continue;
    // ACIS can list a hole first. Only triangulate if one ring encloses the
    // extents of every other ring. Keep disjoint boundaries as outlines.
    const boxes = rings.map(ring =>
      new Box3()
        .setFromPoints(ring.map(p => new Vector3(...p)))
        .expandByScalar(1e-5)
    );
    const outer = boxes.findIndex(bounds => {
      const box = bounds.clone();
      const size = box.getSize(new Vector3());
      const depth = Math.min(size.x, size.y, size.z);
      // Cutouts in a curved surface need only fit the projected outer ring.
      const axis = depth === size.x ? "x" : depth === size.y ? "y" : "z";
      box.min[axis] = -Infinity;
      box.max[axis] = Infinity;
      return boxes.every(b => box.containsBox(b));
    });
    if (outer >= 0)
      out.polygon(
        rings[outer],
        rings.filter((_, i) => i !== outer)
      );
  }
  for (const edge of g.edges) {
    const points = sampleEdge(model, edge);
    if (!points) continue;
    for (let i = 1; i < points.length; i++)
      out.lines.push(...points[i - 1], ...points[i]);
    if (out.lines.length >= 1_500_000) break;
  }
}

function polyface(out: Geometry, entity: DwgPolyline2dEntity) {
  for (const v of entity.vertices) {
    if (!(v.flag & 64)) continue;
    out.positions.push(v.x, v.y, v.z);
  }
  for (const v of entity.vertices) {
    if (v.flag & 64) continue;
    // Signed one-based indices. A negative sign only hides the edge.
    const [a, b, c, d] = [
      v.polyfaceIndex0,
      v.polyfaceIndex1,
      v.polyfaceIndex2,
      v.polyfaceIndex3,
    ].map(i => Math.abs(i ?? 0) - 1);
    out.triangle(a, b, c);
    if (d >= 0) out.triangle(a, c, d);
  }
}

function subdivision(out: Geometry, e: DwgMeshEntity) {
  if (e.subdivisionLevel > 0) out.partial = true;
  for (let i = 0; i < e.faces.length;) {
    const n = e.faces[i++];
    if (!Number.isInteger(n) || n < 3 || n > 2048 || i + n > e.faces.length) {
      out.partial = true;
      break;
    }
    const points: Point[] = [];
    for (const index of e.faces.subarray(i, i + n)) {
      const j = index * 3;
      if (j < 0 || j + 2 >= e.vertices.length) {
        out.partial = true;
        break;
      }
      points.push([e.vertices[j], e.vertices[j + 1], e.vertices[j + 2]]);
    }
    if (points.length === n) out.polygon(points);
    i += n;
  }
}

function insertMatrix(e: DwgInsertEntity, base: DwgPoint3D) {
  const z = new Vector3(
    ...xyz(e.extrusionDirection ?? { x: 0, y: 0, z: 1 })
  ).normalize();
  const x = (
    Math.abs(z.x) < 1 / 64 && Math.abs(z.y) < 1 / 64
      ? new Vector3(0, 1, 0)
      : new Vector3(0, 0, 1)
  )
    .cross(z)
    .normalize();
  return new Matrix4()
    .makeBasis(x, new Vector3().crossVectors(z, x), z)
    .multiply(new Matrix4().makeTranslation(...xyz(e.insertionPoint)))
    .multiply(new Matrix4().makeRotationZ(e.rotation ?? 0))
    .scale(new Vector3(e.xScale ?? 1, e.yScale ?? 1, e.zScale ?? 1))
    .multiply(new Matrix4().makeTranslation(-base.x, -base.y, -base.z));
}

function indexedColor(index: number | undefined) {
  const palette = [
    0xa5b6d0, 0xba3835, 0xdcb641, 0x229657, 0x258aa2, 0x1e50cc, 0x9945ab,
    0xb0bacb, 0x676d76, 0x9698a0,
  ];
  if (!index || index < 0 || index > 255) return new Color(0x8da5c8);
  if (index < 10) return new Color(palette[index]);
  if (index >= 250) return new Color(0x202020 + (index - 250) * 0x242424);
  // ACI 10–249 has 24 hues, each with five intensities and two saturations.
  const hue = (Math.floor(index / 10) - 1) / 24;
  const v = [1, 0.8, 0.6, 0.5, 0.3][Math.floor((index % 10) / 2)];
  const lightness = v * (index % 2 ? 0.75 : 0.5);
  return new Color()
    .setHSL(
      hue,
      (v - lightness) / Math.min(lightness, 1 - lightness),
      lightness
    )
    .convertSRGBToLinear();
}

const solidsTypes = new Set(["3DSOLID", "REGION", "SURFACE"]);
function isPolyface(e: DwgEntity) {
  return e.type === "POLYLINE2D" && !!((e as DwgPolyline2dEntity).flag & 64);
}

export function extractDwgGeometry(
  db: DwgDatabase,
  file: ArrayBuffer,
  progress: (percent: number) => void
): DwgPreview | undefined {
  const blocks = new Map(
    db.tables.BLOCK_RECORD.entries.map(b => [b.name.toUpperCase(), b])
  );
  const root = blocks.get("*MODEL_SPACE");
  if (!root) return;
  const layers = new Map(db.tables.LAYER.entries.map(l => [l.name, l]));
  const instances: { e: DwgEntity; matrix: Matrix4 }[] = [];
  const path = new Set<string>();
  let visited = 0,
    partial = false;
  function collect(block: NonNullable<typeof root>, matrix: Matrix4) {
    if (path.has(block.name) || path.size > 32) {
      partial = true;
      return;
    }
    path.add(block.name);
    for (const e of block.entities) {
      if (++visited > 500_000 || instances.length >= 30000) {
        partial = true;
        break;
      }
      const layer = layers.get(e.layer);
      if (layer?.off || layer?.frozen || e.isVisible === false) continue;
      if (e.type === "INSERT") {
        const insert = e as DwgInsertEntity;
        const child = blocks.get(insert.name.toUpperCase());
        if (child)
          collect(
            child,
            matrix
              .clone()
              .multiply(insertMatrix(insert, child.basePoint ?? origin))
          );
      } else if (
        solidsTypes.has(e.type) ||
        e.type === "MESH" ||
        e.type === "3DFACE" ||
        isPolyface(e)
      ) {
        instances.push({ e, matrix });
      }
    }
    path.delete(block.name);
  }
  collect(root, new Matrix4());
  if (!instances.some(({ e }) => e.type !== "REGION")) return;
  progress(0);
  let extra: Map<string, Uint8Array> | undefined;
  const cache = new Map<DwgEntity, Geometry>();
  const meshes: ParsedMeshData["meshes"] = [];
  const lines: number[] = [];
  let count = 0,
    total = 0,
    coordinates = 0,
    last = 0;
  const temp = new Vector3();
  for (const [i, { e, matrix }] of instances.entries()) {
    const percent = Math.floor((i * 100) / instances.length);
    if (percent !== last) progress((last = percent));
    try {
      let g = cache.get(e);
      if (!g) {
        g = new Geometry();
        if (isPolyface(e)) polyface(g, e as DwgPolyline2dEntity);
        else if (e.type === "MESH") subdivision(g, e as DwgMeshEntity);
        else if (e.type === "3DFACE") {
          const face = e as Dwg3dFaceEntity;
          const { corner1: a, corner2: b, corner3: c, corner4: d } = face;
          g.polygon(
            (d && !near(xyz(c), xyz(d)) ? [a, b, c, d] : [a, b, c]).map(xyz)
          );
        } else {
          const solid = e as DwgModelerGeometryEntity;
          if (!solid.sabBytes && !solid.data) extra ??= readDwgAcDs(file);
          solids(
            g,
            solid,
            solid.sabBytes ?? extra?.get(e.handle.toUpperCase())
          );
        }
        cache.set(e, g);
      }
      total += g.indices.length / 3;
      coordinates += g.positions.length;
      if (
        coordinates > maxTriangles * 9 ||
        total > maxTriangles ||
        lines.length + g.lines.length > 6_000_000
      ) {
        partial = true;
        break;
      }
      const transform = (
        p: number[],
        dest: Float32Array | number[],
        offset = 0
      ) => {
        for (let j = 0; j < p.length; j += 3) {
          temp.fromArray(p, j).applyMatrix4(matrix);
          if (!Number.isFinite(temp.x + temp.y + temp.z))
            throw Error("Invalid DWG coordinate");
          dest[offset + j] = temp.x;
          dest[offset + j + 1] = temp.z;
          dest[offset + j + 2] = -temp.y;
        }
      };
      if (g.indices.length) {
        const array = new Float32Array(g.positions.length);
        transform(g.positions, array);
        const layer = layers.get(e.layer);
        const aci = e.colorIndex === 256 ? layer?.colorIndex : e.colorIndex;
        const rgb = e.color ?? (aci === 256 ? layer?.color : undefined);
        const color = rgb != null ? new Color(rgb) : indexedColor(aci);
        meshes.push({
          name: e.layer,
          color: [color.r, color.g, color.b],
          attributes: { position: { array } },
          index: { array: new Uint32Array(g.indices) },
        });
      }
      transform(g.lines, lines, lines.length);
      if (g.partial || !g.indices.length) partial = true;
      if (g.lines.length || g.indices.length) count++;
    } catch {
      partial = true;
    }
  }
  progress(100);
  // Keep plans containing a few fixtures in the drawing view by default.
  const startIn3d = count > 0 && count * 4 >= root.entities.length;
  return {
    mesh: { meshes, lines: lines.length ? new Float32Array(lines) : undefined },
    entities: count,
    startIn3d,
    partial: partial || !count,
  };
}

// Keep large vertex arrays and modeler payloads off the main thread. The CAD
// canvas consumes the same 2D records as before; 3DFACE remains in both views.
export function retainDrawing(db: DwgDatabase) {
  const keep = (e: DwgEntity) =>
    !isPolyface(e) && !solidsTypes.has(e.type) && e.type !== "MESH";
  for (const b of db.tables.BLOCK_RECORD.entries)
    b.entities = b.entities.filter(keep);
  db.entities = db.entities.filter(keep);
}
