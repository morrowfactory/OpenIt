import { getOcctBinary } from "./occtBinary";
import type { ParsedMeshData } from "@/components/ThreeViewer";
import type { MeshQuality } from "./fileMetadata";
import type { StepBatch } from "./step.worker";

export type StepOptions = {
  signal?: AbortSignal;
  onProgress?: (current: number, total: number, preview: ParsedMeshData) => void;
};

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
          queue.push(queue.shift()!);
          next(worker);
          const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0;
          if (memory >= 8 && navigator.hardwareConcurrency >= 4 && file.size <= 80 * 1024 * 1024) {
            try {
              next(start());
            } catch {
              // Browsers can limit the number of workers. The first worker drains the queue.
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
