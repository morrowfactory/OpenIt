import { afterEach, expect, it, vi } from "vitest";
import { readStep } from "../client/src/lib/stepReader";

vi.mock("../client/src/lib/occtBinary", () => ({
  getOcctBinary: async () => new ArrayBuffer(8),
}));

const draw = (id: number) => ({ id, meshes: [{ name: String(id) }] });
function setup(memory: number, sizes = [20, 30, 10], { cores = 8, high = false, capacity = 3 } = {}) {
  const workers: MockWorker[] = [];
  class MockWorker {
    constructor() {
      if (workers.length >= capacity) throw new Error("Worker limit");
      workers.push(this);
    }
    postMessage = vi.fn();
    terminate = vi.fn();
    onmessage!: (event: { data: unknown }) => void;
    send(data: unknown) { this.onmessage({ data }); }
  }
  vi.stubGlobal("navigator", { deviceMemory: memory, hardwareConcurrency: cores });
  vi.stubGlobal("Worker", MockWorker);
  const controller = new AbortController();
  const onProgress = vi.fn();
  const promise = readStep(new File([], "model.stp"), high ? "high" : "standard", {
    signal: controller.signal, onProgress,
  });
  const batches = sizes.map((size, id) => ({ id, bytes: new Uint8Array(size) }));
  workers[0].send({ batches });
  return { workers, promise, onProgress, controller };
}

afterEach(() => { vi.unstubAllGlobals(); });

const sizes = [3, 1, 4, 2, 6, 5];
it("大装配体同时处理最小批和两批重任务，完成后仍按文件顺序交付", async () => {
  const { workers, promise } = setup(8, sizes);
  expect(workers.map(w => w.postMessage.mock.lastCall![0].batch.id)).toEqual([1, 4, 5]);
  const [a, b, c] = workers;
  a.send(draw(1));
  c.send(draw(5));
  b.send(draw(4));
  b.send(draw(3));
  c.send(draw(0));
  a.send(draw(2));
  expect((await promise).meshes.map(m => m.name)).toEqual(["0", "1", "2", "3", "4", "5"]);
  for (const worker of workers) expect(worker.terminate).toHaveBeenCalledOnce();
});

it("第三个线程创建失败时由前两个线程完成，不丢批次", async () => {
  const { workers, promise } = setup(8, sizes, { capacity: 2 });
  expect(workers).toHaveLength(2);
  for (const id of [1, 5, 2, 0, 3]) {
    expect(workers[0].postMessage.mock.lastCall![0].batch.id).toBe(id);
    workers[0].send(draw(id));
  }
  workers[1].send(draw(4));
  expect((await promise).meshes).toHaveLength(6);
});

it("限制低内存、少核心、高精度和重批次的并行数", async () => {
  const MiB = 1024 * 1024;
  for (const [job, expected] of [
    [setup(4, sizes), 1], [setup(8, sizes, { cores: 4 }), 2],
    [setup(8, sizes, { high: true }), 2], [setup(8, [...sizes, 13 * MiB]), 2],
    [setup(8, [...sizes, 8 * MiB, 8 * MiB, 8 * MiB]), 2],
  ] as const) {
    expect(job.workers).toHaveLength(expected);
    job.controller.abort();
    await expect(job.promise).rejects.toMatchObject({ name: "AbortError" });
  }
});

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
