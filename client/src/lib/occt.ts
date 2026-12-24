import occtimportjs from "occt-import-js";

import { getOcctBinary, OCCT_WASM_URL } from "./occtBinary";

type Occt = Awaited<ReturnType<typeof occtimportjs>>;
let occtInstance: Occt | null = null;

export async function getOcctInstance(binary?: ArrayBuffer): Promise<Occt> {
  if (occtInstance) return occtInstance;
  const wasmBinary = binary ?? await getOcctBinary();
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
