export const OCCT_WASM_URL =
  "/assets/vendor/v1/occt-import-js/occt-import-js.wasm";

const digest = import.meta.env.OCCT_SHA256 as string;
let pending: Promise<ArrayBuffer> | undefined;

async function download(url: string, compressed: boolean) {
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error("3D 预览引擎加载失败：" + response.status);
  let bytes = await response.arrayBuffer();
  // Some hosts already decode Content-Encoding before handing us the body.
  if (compressed && new Uint8Array(bytes)[0] === 0x1f) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    bytes = await new Response(stream).arrayBuffer();
  }
  if (bytes.byteLength < 8 || new DataView(bytes).getUint32(0) !== 0x0061736d) {
    throw new Error("3D 预览引擎响应不是有效的 WebAssembly");
  }
  if (digest && globalThis.crypto?.subtle) {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (Array.from(hash, n => n.toString(16).padStart(2, "0")).join("") !== digest) {
      throw new Error("3D 预览引擎响应不是有效的 WebAssembly");
    }
  }
  return bytes;
}

async function load() {
  if (digest && typeof DecompressionStream !== "undefined") {
    try {
      return await download(OCCT_WASM_URL + "." + digest.slice(0, 16) + ".gz", true);
    } catch {
      // Older deployments and embedded browsers can still use the original file.
    }
  }
  return download(OCCT_WASM_URL + (digest ? "?v=" + digest.slice(0, 16) : ""), false);
}

// Retain only the verified engine, never a user's file or model. Do not transfer
// this buffer to a worker: detaching it would break the next preview.
export function getOcctBinary() {
  return pending ??= load().catch(error => {
    pending = undefined;
    throw error;
  });
}
