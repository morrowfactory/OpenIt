import { loadWasmBinary } from "./wasmBinary";

export const OCCT_WASM_URL =
  "/assets/vendor/v1/occt-import-js/occt-import-js.wasm";

const digest = import.meta.env.OCCT_SHA256 as string;
let pending: Promise<ArrayBuffer> | undefined;

// Retain only the verified engine, never a user's file or model. Do not transfer
// this buffer to a worker: detaching it would break the next preview.
export function getOcctBinary() {
  return pending ??= loadWasmBinary(OCCT_WASM_URL, digest).catch(error => {
    pending = undefined;
    throw error;
  });
}
