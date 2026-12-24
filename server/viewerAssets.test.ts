import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire, findPackageJSON } from "node:module";
import { buildSync } from "esbuild";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadStepSample } from "../client/src/lib/stepSample";

const root = path.resolve(import.meta.dirname, "..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

describe("self-hosted CAD viewer assets", () => {
  it("生产服务导入静态资源模块时不依赖构建目录下的引擎文件", () => {
    const dir = mkdtempSync(path.join(root, ".viewer-test-"));
    try {
      const outfile = path.join(dir, "static.mjs");
      buildSync({
        entryPoints: [path.join(root, "server/_core/vite.ts")],
        bundle: true, platform: "node", packages: "external", format: "esm", outfile,
      });
      execFileSync(process.execPath, [outfile], { timeout: 15000 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("does not use the retired CloudFront CAD asset host", () => {
    const sources = [
      read("client/src/lib/fileParser.ts"),
      read("client/src/lib/occt.ts"),
      read("client/src/lib/occtBinary.ts"),
      read("client/src/lib/cadFontConfig.ts"),
      read("client/src/components/DwgViewerComponent.tsx"),
    ];
    expect(sources.join("\n")).not.toContain("d2xsxph8kpxj0f.cloudfront.net");
    expect(sources.join("\n")).not.toContain("mlightcad.gitlab.io/cad-data");
  });

  it("uses same-origin WASM and CAD data paths", () => {
    expect(read("client/src/lib/occtBinary.ts")).toContain(
      '"/assets/vendor/v1/occt-import-js/occt-import-js.wasm"'
    );
    expect(read("client/src/lib/cadFontConfig.ts")).toContain(
      '"/assets/vendor/v1/cad-data/"'
    );
  });

  it("only declares audited open-source font packages", () => {
    const syncScript = read("scripts/sync-viewer-assets.mjs");
    expect(syncScript).toContain("@fontsource/noto-sans-sc");
    expect(syncScript).toContain("@fontsource/noto-sans-mono");
    expect(syncScript).not.toMatch(
      /arial\.woff|simhei\.woff|simsun\.woff|simkai\.woff/
    );
  });

  it("DWG 线程与引擎使用同一版本目录，并附带完整 GPLv3 许可文本", () => {
    const sync = read("scripts/sync-viewer-assets.mjs");
    const dir = sync.match(/const dwgDir = "(dwg\/\d+)"/)?.[1];
    expect(read("client/src/lib/dwgProgress.ts")).toContain(`/assets/vendor/v1/${dir}/geometry-worker.js`);
    const model = createRequire(import.meta.url).resolve("@mlightcad/data-model");
    const dxf = findPackageJSON("@mlightcad/dxf-json", model)!;
    const license = readFileSync(path.join(path.dirname(dxf), "LICENSE"), "utf8");
    expect(license).toContain("Version 3, 29 June 2007");
    expect(license).toContain("END OF TERMS AND CONDITIONS");
  });
});

describe("STEP 示例", () => {
  const source = read("client/public/studio/drive.step");
  afterEach(() => vi.unstubAllGlobals());

  it("标准精度直接使用预览，保留真实原件供保存和切换精度", async () => {
    const data = { meshes: [{ attributes: { position: { array: [0, 0, 0] } }, index: { array: [0] } }] };
    const fetch = vi.fn().mockResolvedValue(Response.json({ source, data }));
    vi.stubGlobal("fetch", fetch);
    const sample = await loadStepSample("standard");
    expect(sample.data).toEqual(data);
    expect(await sample.file.text()).toBe(source);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("预览损坏时绕过缓存获取原件", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response("incomplete"))
      .mockResolvedValueOnce(new Response(source));
    vi.stubGlobal("fetch", fetch);
    const sample = await loadStepSample("standard");
    expect(sample.data).toBeUndefined();
    expect(await sample.file.text()).toBe(source);
    expect(fetch).toHaveBeenLastCalledWith("/studio/drive.step", { cache: "no-store" });
  });

  it("高精度直接读原件，截断内容不得送入解析器", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(source.slice(0, 8192)));
    vi.stubGlobal("fetch", fetch);
    await expect(loadStepSample("high")).rejects.toThrow("Incomplete drive.step");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
