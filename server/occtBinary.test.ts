import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const wasm = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
const hash = createHash("sha256").update(wasm).digest("hex");
const request = vi.fn();
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("OCCT_SHA256", hash);
  vi.stubGlobal("fetch", request.mockReset());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("并发解析与同页复开只下载一次带版本的压缩引擎", async () => {
  const { getOcctBinary, OCCT_WASM_URL } = await import("../client/src/lib/occtBinary");
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(new Response(gzipSync(wasm)));
  const [a, b] = await Promise.all([getOcctBinary(), getOcctBinary()]);
  expect(new Uint8Array(a)).toEqual(wasm);
  expect(b).toBe(a);
  expect(await getOcctBinary()).toBe(a);
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith(OCCT_WASM_URL + "." + hash.slice(0, 16) + ".gz", { cache: "force-cache" });
});

it("允许服务器已解压的响应", async () => {
  const { getOcctBinary } = await import("../client/src/lib/occtBinary");
  request.mockResolvedValueOnce(new Response(wasm));
  expect(new Uint8Array(await getOcctBinary())).toEqual(wasm);
  expect(request).toHaveBeenCalledOnce();
});

it("错误版本回退到原始引擎，失败后不缓存错误", async () => {
  const { getOcctBinary } = await import("../client/src/lib/occtBinary");
  request.mockResolvedValueOnce(new Response(gzipSync(Uint8Array.of(...wasm, 0))))
    .mockResolvedValueOnce(new Response("<html>"))
    .mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockResolvedValueOnce(new Response(wasm));
  await expect(getOcctBinary()).rejects.toThrow("WebAssembly");
  expect(new Uint8Array(await getOcctBinary())).toEqual(wasm);
  expect(request).toHaveBeenCalledTimes(4);
});

it("缺少浏览器解压能力时直接使用原版", async () => {
  vi.stubGlobal("DecompressionStream", undefined);
  const { getOcctBinary, OCCT_WASM_URL } = await import("../client/src/lib/occtBinary");
  request.mockResolvedValueOnce(new Response(wasm));
  expect(new Uint8Array(await getOcctBinary())).toEqual(wasm);
  expect(request.mock.calls[0][0]).toBe(OCCT_WASM_URL + "?v=" + hash.slice(0, 16));
});
