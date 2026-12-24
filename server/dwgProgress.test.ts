import { afterEach, expect, it, vi } from "vitest";
import type { AcApDocManager } from "@mlightcad/cad-simple-viewer";
import {
  AcDbDatabase,
  AcDbDatabaseConverterManager,
  AcDbFileType,
} from "@mlightcad/data-model";
import { DWG_WORKER_URL, openDwg } from "@/lib/dwgProgress";

const registry = AcDbDatabaseConverterManager.instance;
const base = registry.get(AcDbFileType.DXF)!;

// Use the engine's event bus and converter registry without starting WebGL.
function load(signal: AbortSignal, progress = vi.fn()) {
  registry.register(AcDbFileType.DWG, base);
  const database = new AcDbDatabase();
  const manager = {
    curDocument: { database },
    async openDocument(_: string, buffer: ArrayBuffer) {
      await registry.get(AcDbFileType.DWG)!["parse"](buffer);
      for (const percentage of [6, 32, 64.7, 32, 100]) {
        database.events.openProgress.dispatch({
          database,
          percentage,
          stage: "CONVERSION",
          subStage: "ENTITY",
          subStageStatus: "IN-PROGRESS",
        });
      }
      return true;
    },
  };
  return openDwg(
    manager as unknown as AcApDocManager,
    "test.dwg",
    new ArrayBuffer(8),
    signal,
    progress
  );
}

afterEach(() => {
  registry.unregister(AcDbFileType.DWG);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("取消立即终止 DWG 解析并恢复转换器", async () => {
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage() {}
    }
  );
  const controller = new AbortController();
  const pending = load(controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(terminate).toHaveBeenCalledTimes(1);
  expect(registry.get(AcDbFileType.DWG)).toBe(base);
});

it.each(["out of memory", "timed out"])(
  "出现 %s 时不重复分配解析资源",
  async error => {
    const terminate = vi.fn();
    vi.stubGlobal(
      "Worker",
      class {
        onmessage!: (event: MessageEvent) => void;
        terminate = terminate;
        postMessage({ id }: { id: string }) {
          this.onmessage(
            new MessageEvent("message", { data: { id, success: false, error } })
          );
        }
      }
    );
    await expect(load(new AbortController().signal)).rejects.toThrow(error);
    expect(terminate).toHaveBeenCalledTimes(1);
  }
);

it("新解析器不兼容时回退，真实转换进度不倒退、不提前报完成", async () => {
  const progress = vi.fn();
  const urls: string[] = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal(
    "Worker",
    class {
      onmessage!: (event: MessageEvent) => void;
      constructor(url: string) {
        urls.push(url);
      }
      terminate() {}
      postMessage({ id }: { id: string }) {
        if (urls.length === 1) {
          for (const progress of [40, 39, 70]) {
            this.onmessage(
              new MessageEvent("message", { data: { id, progress } })
            );
          }
        }
        this.onmessage(
          new MessageEvent("message", {
            data: { id, success: urls.length === 2, data: { model: {} } },
          })
        );
      }
    }
  );
  await expect(load(new AbortController().signal, progress)).resolves.toBe(
    true
  );
  expect(urls).toEqual([DWG_WORKER_URL, "/assets/libredwg-parser-worker.js"]);
  expect(progress.mock.calls).toEqual([
    [40, true],
    [70, true],
    [undefined, false],
    [6, false],
    [32, false],
    [64, false],
  ]);
});

it("慢速首次加载引擎不占用小图纸的解析超时，加载后重新计时", async () => {
  vi.useFakeTimers();
  const terminate = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      onmessage!: (event: MessageEvent) => void;
      terminate = terminate;
      postMessage({ id }: { id: string }) {
        setTimeout(
          () =>
            this.onmessage(
              new MessageEvent("message", { data: { id, ready: true } })
            ),
          45_000
        );
      }
    }
  );
  const report = vi.fn();
  const pending = expect(
    load(new AbortController().signal, report)
  ).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(45_000);
  expect(terminate).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith(undefined, false);
  await vi.advanceTimersByTimeAsync(31_001);
  await pending;
  expect(terminate).toHaveBeenCalledTimes(1);
});
