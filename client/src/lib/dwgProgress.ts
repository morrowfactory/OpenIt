import type { AcApDocManager } from "@mlightcad/cad-simple-viewer";
import {
  AcDbDatabaseConverterManager,
  AcDbFileType,
  type AcDbParsingTaskResult,
  type AcDbProgressdEventArgs,
} from "@mlightcad/data-model";
import { preserveDwgIndent } from "./dwgTextLayout";

export const DWG_WORKER_URL = "/assets/vendor/v1/dwg/2/geometry-worker.js";
const legacyWorker = "/assets/libredwg-parser-worker.js";
type DwgResult = AcDbParsingTaskResult<unknown> & {
  model3d?: import("./dwgGeometry").DwgPreview;
};
type Progress = (percent: number | undefined, extracting: boolean) => void;

// The viewer's worker API treats the first message as the final response.
// Own one worker per attempt so progress messages and aborts stay local to it.
async function parseDwg(
  url: string,
  input: ArrayBuffer,
  timeout: number,
  signal: AbortSignal,
  report: Progress
) {
  signal.throwIfAborted();
  const worker = new Worker(url, { type: "module" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<DwgResult>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      const restartTimeout = (limit = timeout) => {
        clearTimeout(timer);
        timer = setTimeout(
          () => reject(new Error("DWG parser timed out")),
          limit
        );
      };
      // A cold engine download is independent of the drawing size.
      restartTimeout(120_000);
      worker.onerror = event =>
        reject(new Error(event.message || "DWG worker failed"));
      worker.onmessageerror = () =>
        reject(new Error("DWG worker response failed"));
      let previous = -1;
      worker.onmessage = ({ data }) => {
        if (data?.id !== "dwg" || signal.aborted) return;
        if (data.ready) {
          restartTimeout();
          report(undefined, false);
        } else if (typeof data.progress === "number") {
          const percent = Math.floor(data.progress);
          if (percent > previous && percent <= 100) {
            previous = percent;
            restartTimeout();
            report(percent, true);
          }
        } else if (data.success && data.data?.model) {
          resolve(data.data);
        } else {
          reject(new Error(data.error || "DWG parser failed"));
        }
      };
      // Retain the original buffer for old drawings that need the legacy parser.
      worker.postMessage({ id: "dwg", input });
    });
  } finally {
    worker.terminate();
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
}

async function decode(
  input: ArrayBuffer,
  timeout: number,
  signal: AbortSignal,
  report: Progress
) {
  try {
    return await parseDwg(DWG_WORKER_URL, input, timeout, signal, report);
  } catch (error) {
    if (
      signal.aborted ||
      /time.?out|timed out|memory|allocation|OOM/i.test(String(error))
    ) {
      throw error;
    }
    console.warn("DWG parser failed, retrying with the legacy parser", error);
    report(undefined, false);
    return parseDwg(legacyWorker, input, timeout, signal, report);
  }
}

export async function openDwg(
  manager: AcApDocManager,
  name: string,
  buffer: ArrayBuffer,
  signal: AbortSignal,
  onProgress: Progress,
  onModel?: (result: DwgResult) => void | Promise<void>
) {
  const registry = AcDbDatabaseConverterManager.instance;
  const converter = registry.get(AcDbFileType.DWG);
  if (!converter) throw new Error("DWG converter unavailable");

  // Scope the parser and its worker to this job. The bundled converter otherwise
  // hides the worker until it finishes, even after the view has been destroyed.
  const job: typeof converter = Object.create(converter);
  job["parse"] = async (data, timeout) => {
    const result = await decode(
      data,
      job["getParserWorkerTimeout"](data, timeout),
      signal,
      onProgress
    );
    signal.throwIfAborted();
    await onModel?.(result);
    signal.throwIfAborted();
    return result;
  };
  job["onError"] = error =>
    signal.aborted || converter["onError"].call(job, error);

  const { entityAppended, openProgress } = manager.curDocument.database.events;
  let previous = 0;
  const report = (event: AcDbProgressdEventArgs) => {
    // The parser has its own stage. ENTITY can report its initial value again
    // after the last batch. Never regress or display overall completion early.
    if (event.subStageStatus === "ERROR" || event.subStage === "END") return;
    signal.throwIfAborted();
    const percent = Math.floor(event.percentage);
    if (event.subStage !== "PARSE" && percent > previous && percent < 100) {
      previous = percent;
      onProgress(percent, false);
    }
  };

  registry.register(AcDbFileType.DWG, job);
  entityAppended.addEventListener(preserveDwgIndent);
  openProgress.addEventListener(report);
  try {
    return await manager.openDocument(name, buffer, { minimumChunkSize: 1000 });
  } finally {
    entityAppended.removeEventListener(preserveDwgIndent);
    openProgress.removeEventListener(report);
    if (registry.get(AcDbFileType.DWG) === job)
      registry.register(AcDbFileType.DWG, converter);
  }
}
