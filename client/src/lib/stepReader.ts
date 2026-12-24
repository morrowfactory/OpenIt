import type { ParsedMeshData } from "@/components/ThreeViewer";
import type { MeshQuality } from "./fileMetadata";

export type StepOptions = {
  signal?: AbortSignal;
  onProgress?: (current: number, total: number) => void;
};

export function readStep(file: File, quality: MeshQuality, options: StepOptions = {}) {
  return new Promise<ParsedMeshData>((resolve, reject) => {
    const { signal, onProgress } = options;
    if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
    let worker: Worker;
    try {
      worker = new Worker(new URL("./step.worker.ts", import.meta.url), { type: "module" });
    } catch {
      throw new Error("三维解析引擎加载失败，请检查网络后重试。");
    }
    const finish = () => {
      worker.terminate();
      signal?.removeEventListener("abort", cancel);
    };
    function cancel() {
      finish();
      reject(new DOMException("Cancelled", "AbortError"));
    }
    signal?.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.current) return onProgress?.(data.current, data.total);
      finish();
      if (data.error) reject(new Error(data.error));
      else resolve(data);
    };
    worker.onmessageerror = worker.onerror = () => {
      finish();
      reject(new Error("三维解析中断，请关闭其他页面后重试。"));
    };
    try {
      worker.postMessage({ file, quality });
    } catch {
      finish();
      reject(new Error("无法读取文件，请先将文件下载到本机后重试。"));
    }
  });
}
