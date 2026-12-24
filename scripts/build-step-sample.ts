import { readFile, writeFile } from "node:fs/promises";
import occtImport from "occt-import-js";
import { QUALITY_PRESETS } from "../client/src/lib/fileMetadata";

// Keep the source and its mesh together so saving and changing quality use the same STEP.
const studio = new URL("../client/public/studio/", import.meta.url);
const bytes = await readFile(new URL("drive.step", studio));
const source = bytes.toString("utf8");
if (!bytes.equals(Buffer.from(source))) throw new Error("drive.step must be UTF-8");
const occt = await occtImport();
const { linearDeflection, angularDeflection } = QUALITY_PRESETS.standard;
const result = occt.ReadStepFile(bytes, {
  linearUnit: "millimeter",
  linearDeflection,
  angularDeflection,
});
if (!result.success || !result.meshes.length) throw new Error("Cannot build drive.step preview");
const meshes = result.meshes.map(({ name, color, attributes, index }) => ({
  name, color, attributes, index,
}));
await writeFile(new URL("drive-preview.json", studio),
  JSON.stringify({ source, data: { meshes, root: result.root } }));
