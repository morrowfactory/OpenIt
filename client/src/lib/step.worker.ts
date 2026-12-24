import { fetchOcctBinary, getOcctInstance } from "./occt";
import { QUALITY_PRESETS, type MeshQuality } from "./fileMetadata";
import { splitAssembly } from "./stepAssembly";
import type { ParsedMeshData } from "@/components/ThreeViewer";

export type StepBatch = { id: number; bytes: Uint8Array; expected: number };
type Request = { quality: MeshQuality; binary?: ArrayBuffer } & ({ file: File } | { batch: StepBatch });
const worker = self as unknown as {
  onmessage: (event: MessageEvent<Request>) => void;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

worker.onmessage = async ({ data }) => {
  let error = "无法读取文件，请先将文件下载到本机后重试。";
  try {
    const batch = "batch" in data ? data.batch : undefined;
    const bytes = "file" in data ? new Uint8Array(await data.file.arrayBuffer()) : data.batch.bytes;
    let binary = data.binary;
    if (!batch) {
      error = "无法解析 STEP 文件，请检查文件是否完整，或重新导出后再试。";
      const head = new TextDecoder().decode(bytes.subarray(0, 4096));
      if (!/^\s*ISO-10303-21\s*;/i.test(head.replace(/\/\*[\s\S]*?\*\//g, ""))) throw new Error(error);
      if (bytes.length >= 24 * 1024 * 1024) {
        error = "无法完整生成装配体，请尝试导出较小的子装配体。";
        // Overlap the single engine download with local indexing.
        const download = fetchOcctBinary().catch(() => undefined);
        const batches = splitAssembly(bytes)?.map(({ read, expected }, id) => ({ id, bytes: read(), expected }));
        error = "三维解析引擎加载失败，请检查网络后重试。";
        binary = await download;
        if (!binary) throw new Error(error);
        if (batches) {
          // Transfer the queue before loading OCCT so the STEP index can be reclaimed.
          worker.postMessage({ batches, binary }, [binary, ...batches.map(b => b.bytes.buffer)]);
          return;
        }
      }
    }
    error = "三维解析引擎加载失败，请检查网络后重试。";
    const occt = await getOcctInstance(binary);
    const { linearDeflection, angularDeflection } = QUALITY_PRESETS[data.quality];
    error = "无法完整生成装配体，请尝试导出较小的子装配体。";
    const result = occt.ReadStepFile(bytes, { linearUnit: "millimeter", linearDeflection, angularDeflection });
    if (!result.success && !batch) {
      error = "无法解析 STEP 文件，请检查文件是否完整，或重新导出后再试。";
      throw new Error(error);
    }
    const meshes: ParsedMeshData["meshes"] = [];
    const transfer: ArrayBuffer[] = [];
    if (!result.success || !result.meshes.length || (batch && result.meshes.length !== batch.expected)) {
      throw new Error(error);
    }
    for (const mesh of result.meshes) {
      const position = new Float32Array(mesh.attributes.position.array);
      const normal = mesh.attributes.normal && new Float32Array(mesh.attributes.normal.array);
      const index = new Uint32Array(mesh.index.array);
      if (!position.length || !index.length || position.length % 3 || index.length % 3 ||
          !position.every(Number.isFinite) || index.some(n => n >= position.length / 3)) {
        throw new Error(error);
      }
      transfer.push(position.buffer, index.buffer);
      if (normal) transfer.push(normal.buffer);
      meshes.push({
        name: mesh.name || "unnamed",
        color: mesh.color || undefined,
        attributes: { position: { array: position }, normal: normal ? { array: normal } : undefined },
        index: { array: index },
      });
    }
    worker.postMessage({ meshes, id: batch?.id }, transfer);
  } catch {
    worker.postMessage({ error });
  }
};
