import { getOcctBinary } from "./occtBinary";
import type { ParsedMeshData } from "@/components/ThreeViewer";
import type { MeshQuality } from "./fileMetadata";
import type { StepBatch } from "./step.worker";

export type StepOptions = {
  signal?: AbortSignal;
  onProgress?: (current: number, total: number, preview: ParsedMeshData) => void;
};

// Each OCCT worker retains its own WASM heap. Bound parallelism by the
// largest batches, even if the source file itself is relatively small.
function workerLimit(file: File, quality: MeshQuality, sorted: StepBatch[]) {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0;
  const cores = navigator.hardwareConcurrency ?? 0;
  const MiB = 1024 * 1024;
  if (memory < 8 || cores < 4 || file.size > 80 * MiB) return 1;
  if (cores < 8 || quality === "high" || file.size > 64 * MiB || sorted.length < 6) return 2;
  const largest = sorted.slice(-3);
  return largest[2].bytes.length <= 12 * MiB &&
    largest.reduce((sum, batch) => sum + batch.bytes.length, 0) <= 22 * MiB ? 3 : 2;
}

export function readStep(file: File, quality: MeshQuality, options: StepOptions = {}) {
  return new Promise<ParsedMeshData>((resolve, reject) => {
    const { signal, onProgress } = options;
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    const workers = new Set<Worker>();
    const results: ParsedMeshData["meshes"][] = [];
    let queue: StepBatch[] = [];
    let total = 0;
    let done = 0;

    function finish(error?: Error) {
      for (const worker of workers) worker.terminate();
      workers.clear();
      signal?.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve({ meshes: results.flat(), batched: total > 0 });
    }
    function cancel() {
      finish(new DOMException("Cancelled", "AbortError"));
    }
    function next(worker: Worker) {
      const batch = queue.at(-1);
      if (batch) {
        worker.postMessage({ batch, quality }, [batch.bytes.buffer]);
        queue.pop();
      } else {
        worker.terminate();
        workers.delete(worker);
      }
    }
    function start() {
      const worker = new Worker(new URL("./step.worker.ts", import.meta.url), { type: "module" });
      workers.add(worker);
      getOcctBinary().then(binary => {
        if (workers.has(worker)) worker.postMessage({ binary });
      }).catch(() => {
        if (workers.has(worker)) finish(new Error("三维解析引擎加载失败，请检查网络后重试。"));
      });
      worker.onmessageerror = worker.onerror = () =>
        finish(new Error("三维解析中断，请关闭其他页面后重试。"));
      worker.onmessage = ({ data }) => {
        if (!workers.has(worker)) return;
        if (data.error) return finish(new Error(data.error));
        if (data.batches) {
          queue = data.batches;
          total = queue.length;
          // Show the lightest batch first, then schedule heavy work early.
          queue.sort((a, b) => a.bytes.length - b.bytes.length);
          const limit = workerLimit(file, quality, queue);
          queue.push(queue.shift()!);
          next(worker);
          while (queue.length && workers.size < limit) {
            try {
              next(start());
            } catch {
              // Already running workers can drain the rest of the queue.
              break;
            }
          }
          return;
        }
        results[data.id ?? 0] = data.meshes;
        if (++done >= total) return finish();
        next(worker);
        onProgress?.(done, total, { meshes: results.flat(), batched: true });
      };
      return worker;
    }
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      start().postMessage({ file, quality });
    } catch {
      finish(new Error("三维解析引擎加载失败，请检查网络后重试。"));
    }
  });
}
