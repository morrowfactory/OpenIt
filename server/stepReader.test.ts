import { afterEach, expect, it, vi } from "vitest";
import { readStep } from "../client/src/lib/stepReader";

vi.mock("../client/src/lib/occtBinary", () => ({
  getOcctBinary: async () => new ArrayBuffer(8),
}));

const draw = (id: number) => ({ id, meshes: [{ name: String(id) }] });
function setup(memory: number) {
  const workers: MockWorker[] = [];
  class MockWorker {
    constructor() { workers.push(this); }
    postMessage = vi.fn();
    terminate = vi.fn();
    onmessage!: (event: { data: unknown }) => void;
    send(data: unknown) { this.onmessage({ data }); }
  }
  vi.stubGlobal("navigator", { deviceMemory: memory, hardwareConcurrency: 8 });
  vi.stubGlobal("Worker", MockWorker);
  const controller = new AbortController();
  const onProgress = vi.fn();
  const promise = readStep(new File([], "model.stp"), "standard", {
    signal: controller.signal, onProgress,
  });
  const batches = [20, 30, 10].map((size, id) => ({ id, bytes: new Uint8Array(size) }));
  workers[0].send({ batches });
  return { workers, promise, onProgress, controller };
}

afterEach(() => { vi.unstubAllGlobals(); });

it("先预览小批次，乱序完成时仍按原顺序交付完整装配体", async () => {
  const { workers: [first, second], promise, onProgress } = setup(8);
  expect(first.postMessage.mock.lastCall![0].batch.id).toBe(2);
  expect(second.postMessage.mock.lastCall![0].batch.id).toBe(1);
  first.send(draw(2));
  expect(onProgress).toHaveBeenCalledWith(1, 3, { meshes: [{ name: "2" }], batched: true });
  first.send(draw(0));
  second.send(draw(1));
  expect((await promise).meshes.map(m => m.name)).toEqual(["0", "1", "2"]);
  expect(onProgress).toHaveBeenCalledTimes(2);
});

it("内存有限时只开一个线程，取消后不再处理后续消息", async () => {
  const { workers, promise, controller, onProgress } = setup(4);
  expect(workers).toHaveLength(1);
  workers[0].send(draw(2));
  controller.abort();
  workers[0].send(draw(1));
  await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  expect(onProgress).toHaveBeenCalledTimes(1);
  expect(workers[0].terminate).toHaveBeenCalledOnce();
});

it("任意批次失败时拒绝残缺模型并终止所有线程", async () => {
  const { workers, promise } = setup(8);
  workers[0].send(draw(2));
  workers[1].send({ error: "读取失败" });
  await expect(promise).rejects.toThrow("读取失败");
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
});
