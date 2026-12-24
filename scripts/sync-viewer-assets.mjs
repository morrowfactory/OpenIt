import { build } from "esbuild";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const assetVersion = "v1";
const vendorRoot = path.join(root, "client/public/assets/vendor");
const output = path.join(vendorRoot, assetVersion);
// /assets is immutable. Bump with DWG_WORKER_URL when the worker or WASM changes.
const dwgDir = "dwg/2";
const dwgWasm = "node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm";
const assets = [
  [
    dwgWasm,
    `${dwgDir}/libredwg-web.wasm`,
    "GPL-3.0",
    "@mlightcad/libredwg-web@0.10.0",
  ],
  [
    "node_modules/occt-import-js/dist/occt-import-js.wasm",
    "occt-import-js/occt-import-js.wasm",
    "LGPL-2.1-or-later",
    "occt-import-js",
  ],
  [
    "assets/viewer-fonts/noto-sans-sc-400.woff",
    "cad-data/fonts/noto-sans-sc-400.woff",
    "OFL-1.1",
    "@fontsource/noto-sans-sc@5.2.8",
  ],
  [
    "assets/viewer-fonts/noto-sans-400.woff",
    "cad-data/fonts/noto-sans-400.woff",
    "OFL-1.1",
    "@fontsource/noto-sans@5.2.8",
  ],
  [
    "assets/viewer-fonts/noto-sans-mono-400.woff",
    "cad-data/fonts/noto-sans-mono-400.woff",
    "OFL-1.1",
    "@fontsource/noto-sans-mono@5.2.8",
  ],
];
const fontCatalog = [
  {
    file: "noto-sans-sc-400.woff",
    name: [
      "Noto Sans CJK SC",
      "Noto Sans SC",
      "simkai",
      "simhei",
      "simsun",
      "gbcbig",
      "hztxt",
    ],
    type: "mesh",
  },
  {
    file: "noto-sans-400.woff",
    name: ["Noto Sans", "arial", "Arial", "Helvetica"],
    type: "mesh",
  },
  {
    file: "noto-sans-mono-400.woff",
    name: ["Noto Sans Mono", "monotxt", "txt", "simplex", "Courier New"],
    type: "mesh",
  },
];

await rm(vendorRoot, { recursive: true, force: true });
// Keep the newer ACIS decoder isolated from the 2D viewer's data-model version.
await build({
  entryPoints: [path.join(root, "client/src/lib/dwg.worker.ts")],
  outfile: path.join(output, dwgDir, "geometry-worker.js"),
  bundle: true, format: "esm", platform: "browser", target: "es2022",
  external: ["node:module"], minify: true,
  define: {
    DWG_WASM_SHA256: JSON.stringify(createHash("sha256").update(await readFile(path.join(root, dwgWasm))).digest("hex")),
  },
  banner: { js: "/*! OpenIt DWG worker | LibreDWG GPL-3.0 | MLightCAD and Three.js MIT | See ./LICENSES/NOTICE.txt for licenses and source. */" },
});
const dwgLicenses = path.join(output, dwgDir, "LICENSES");
await mkdir(dwgLicenses, { recursive: true });
// libredwg-web omits the license text. The pinned DXF dependency ships the full GPLv3.
const dxfPackage = findPackageJSON("@mlightcad/dxf-json", import.meta.resolve("@mlightcad/data-model"));
await copyFile(path.join(path.dirname(dxfPackage), "LICENSE"), path.join(dwgLicenses, "GPL-3.0.txt"));
await copyFile(path.join(root, "node_modules/dwg-geometry/LICENSE"), path.join(dwgLicenses, "MLightCAD-MIT.txt"));
await copyFile(path.join(root, "node_modules/three/LICENSE"), path.join(dwgLicenses, "Three-MIT.txt"));
await copyFile(path.join(root, "LICENSE"), path.join(dwgLicenses, "OpenIt-MIT.txt"));
await writeFile(path.join(dwgLicenses, "NOTICE.txt"), `OpenIt DWG worker and WebAssembly

@mlightcad/libredwg-web 0.10.0 (MLight Lee) — GPL-3.0.txt
https://github.com/mlightcad/libredwg-web
https://www.npmjs.com/package/@mlightcad/libredwg-web/v/0.10.0
The package README describes how to build the WASM module from source.

@mlightcad/data-model 1.17.1 and @mlightcad/geometry-engine 3.17.1 — MLightCAD-MIT.txt
https://github.com/mlightcad/realdwg-web

Three.js 0.183.2 — Three-MIT.txt
https://github.com/mrdoob/three.js/tree/r183

OpenIt integration — OpenIt-MIT.txt
https://github.com/morrowfactory/OpenIt
Check out the revision in /frontend-release.txt and run pnpm install --frozen-lockfile
followed by node scripts/sync-viewer-assets.mjs to bundle client/src/lib/dwg.worker.ts.
`);
const manifest = [];
for (const [sourceName, targetName, license, packageName] of assets) {
  const source = path.join(root, sourceName);
  const target = path.join(output, targetName);
  const bytes = await readFile(source);
  await mkdir(path.dirname(target), { recursive: true });
  await copyFile(source, target);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (packageName === "occt-import-js" || sourceName === dwgWasm) {
    const compressed = gzipSync(bytes, { level: 9 });
    const name = targetName + "." + sha256.slice(0, 16) + ".gz";
    await writeFile(path.join(output, name), compressed);
    manifest.push({
      path: "/assets/vendor/" + assetVersion + "/" + name,
      package: packageName,
      license,
      bytes: compressed.length,
      sha256: createHash("sha256").update(compressed).digest("hex"),
    });
  }
  manifest.push({
    path: `/assets/vendor/${assetVersion}/${targetName}`,
    package: packageName,
    license,
    bytes: bytes.length,
    sha256,
  });
}
await writeFile(
  path.join(output, "cad-data/fonts/fonts.json"),
  `${JSON.stringify(fontCatalog, null, 2)}\n`
);
const licenseTarget = path.join(output, "cad-data/LICENSES/Noto-OFL-1.1.txt");
await mkdir(path.dirname(licenseTarget), { recursive: true });
await copyFile(
  path.join(root, "assets/viewer-fonts/OFL-1.1.txt"),
  licenseTarget
);
const occtLicenseDir = path.join(output, "occt-import-js/LICENSES");
await mkdir(occtLicenseDir, { recursive: true });
await copyFile(
  path.join(
    root,
    "node_modules/occt-import-js/dist/license.occt-import-js.txt"
  ),
  path.join(occtLicenseDir, "occt-import-js-LGPL-2.1.txt")
);
await copyFile(
  path.join(root, "node_modules/occt-import-js/dist/license.occt.txt"),
  path.join(occtLicenseDir, "Open-CASCADE-LGPL-exception.txt")
);
await writeFile(
  path.join(output, "asset-manifest.json"),
  `${JSON.stringify({ generatedBy: "scripts/sync-viewer-assets.mjs", assets: manifest }, null, 2)}\n`
);
console.log(`Synced ${manifest.length} self-hosted viewer assets.`);
