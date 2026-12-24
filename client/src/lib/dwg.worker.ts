import { Dwg_File_Type, LibreDwg } from "@mlightcad/libredwg-web";
import { extractDwgGeometry, retainDrawing } from "./dwgGeometry";

self.onmessage = async ({
  data: { id, input },
}: MessageEvent<{ id: string; input: ArrayBuffer }>) => {
  try {
    const lib = await LibreDwg.create();
    const ptr = lib.dwg_read_data(input, Dwg_File_Type.DWG);
    if (!ptr) throw Error("Failed to read DWG");
    const { database: model, stats: data } = lib.convertEx(ptr);
    lib.dwg_free(ptr);
    const model3d = extractDwgGeometry(model, input, progress =>
      self.postMessage({ id, progress })
    );
    retainDrawing(model);
    const transfer: Transferable[] = [];
    for (const m of model3d?.mesh.meshes ?? []) {
      const vertices = m.attributes.position.array,
        indices = m.index.array;
      if (vertices instanceof Float32Array) transfer.push(vertices.buffer);
      if (indices instanceof Uint32Array) transfer.push(indices.buffer);
    }
    if (model3d?.mesh.lines) transfer.push(model3d.mesh.lines.buffer);
    self.postMessage(
      { id, success: true, data: { model, data, model3d } },
      { transfer }
    );
  } catch (error) {
    self.postMessage({ id, success: false, error: String(error) });
  }
};
