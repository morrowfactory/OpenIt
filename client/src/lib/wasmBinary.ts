async function download(url: string, digest: string, compressed: boolean) {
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

export async function loadWasmBinary(url: string, digest: string) {
  if (digest && typeof DecompressionStream !== "undefined") {
    try {
      return await download(url + "." + digest.slice(0, 16) + ".gz", digest, true);
    } catch {
      // Older deployments and embedded browsers can still use the original file.
    }
  }
  return download(url + (digest ? "?v=" + digest.slice(0, 16) : ""), digest, false);
}
