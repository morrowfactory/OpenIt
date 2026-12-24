import occtimportjs from "occt-import-js";

export const OCCT_WASM_URL =
  "/assets/vendor/v1/occt-import-js/occt-import-js.wasm";

type Occt = Awaited<ReturnType<typeof occtimportjs>>;
let occtInstance: Occt | null = null;

export async function fetchOcctBinary() {
  // Pre-fetch WASM as ArrayBuffer to avoid MIME type issues with instantiateStreaming
  const wasmResponse = await fetch(OCCT_WASM_URL);
  if (!wasmResponse.ok) {
    throw new Error(
      `3D 预览引擎加载失败：${wasmResponse.status} ${wasmResponse.statusText} (${OCCT_WASM_URL})`
    );
  }
  const wasmBinary = await wasmResponse.arrayBuffer();
  const magic = new Uint8Array(
    wasmBinary,
    0,
    Math.min(4, wasmBinary.byteLength)
  );
  if (
    magic.length !== 4 ||
    magic[0] !== 0x00 ||
    magic[1] !== 0x61 ||
    magic[2] !== 0x73 ||
    magic[3] !== 0x6d
  ) {
    const contentType = wasmResponse.headers.get("content-type") || "unknown";
    throw new Error(
      `3D 预览引擎响应不是有效的 WebAssembly（Content-Type: ${contentType}）`
    );
  }

  return wasmBinary;
}

export async function getOcctInstance(binary?: ArrayBuffer): Promise<Occt> {
  if (occtInstance) return occtInstance;
  const wasmBinary = binary ?? await fetchOcctBinary();
  // Pass wasmBinary directly to bypass instantiateStreaming and avoid MIME errors
  occtInstance = await occtimportjs({
    wasmBinary,
    locateFile: (filename: string) => {
      if (filename.endsWith(".wasm")) {
        return OCCT_WASM_URL;
      }
      return filename;
    },
  });

  return occtInstance;
}
