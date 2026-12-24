import { expect, it } from "vitest";
import type { DwgDatabase } from "@mlightcad/libredwg-web";
import { extractDwgGeometry, retainDrawing } from "@/lib/dwgGeometry";

const mesh = {
  type: "POLYLINE2D",
  flag: 64,
  layer: "visible",
  vertices: [
    { flag: 192, x: 1, y: 0, z: 2 },
    { flag: 192, x: 2, y: 0, z: 2 },
    { flag: 192, x: 2, y: 1, z: 2 },
    { flag: 192, x: 1, y: 1, z: 2 },
    {
      flag: 128,
      polyfaceIndex0: 1,
      polyfaceIndex1: -2,
      polyfaceIndex2: 3,
      polyfaceIndex3: 4,
    },
  ],
};
const insert = {
  type: "INSERT",
  name: "part",
  insertionPoint: { x: 10, y: 1, z: 0 },
  rotation: Math.PI / 2,
  xScale: 2,
};
function database(entities: object[]) {
  return {
    tables: {
      BLOCK_RECORD: {
        entries: [
          { name: "*Model_Space", entities },
          { name: "PART", basePoint: { x: 1, y: 0, z: 0 }, entities: [mesh] },
          { name: "unused", entities: [mesh] },
        ],
      },
      LAYER: { entries: [{ name: "hidden", off: true }] },
    },
    entities: [...entities, mesh],
  } as unknown as DwgDatabase;
}

it("多面网格按插入点、基点、缩放和旋转展开，保留负索引对应的面", () => {
  const db = database([insert, { ...mesh, layer: "hidden" }]);
  const progress: number[] = [];
  const preview = extractDwgGeometry(db, new ArrayBuffer(0), p =>
    progress.push(p)
  )!;
  expect(preview).toMatchObject({
    entities: 1,
    partial: false,
    startIn3d: true,
  });
  expect(progress).toEqual([0, 100]);
  const [part] = preview.mesh.meshes;
  expect([...part.attributes.position.array]).toEqual([
    10, 2, -1, 10, 2, -3, 9, 2, -3, 9, 2, -1,
  ]);
  expect([...part.index.array]).toEqual([0, 1, 2, 0, 2, 3]);
  retainDrawing(db);
  expect(db.entities).toEqual([insert]);
  expect(db.tables.BLOCK_RECORD.entries[1].entities).toEqual([]);
});

it("二维图中未插入的块不显示，少量三维构件不改变默认视图", () => {
  const plan = Array(20).fill({ type: "LINE" });
  const read = (entities: object[]) =>
    extractDwgGeometry(database(entities), new ArrayBuffer(0), () => {});
  expect(read(plan)).toBeUndefined();
  expect(read([...plan, insert])).toMatchObject({
    entities: 1,
    startIn3d: false,
  });
  expect(read([{ ...mesh, vertices: mesh.vertices.slice(2) }])).toMatchObject({
    entities: 0,
    partial: true,
    startIn3d: false,
  });
});
