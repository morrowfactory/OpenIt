import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ParseProgress, { type BatchProgress } from "@/components/ParseProgress";
import { I18nProvider, supportedLanguages } from "@/i18n";
import { selectLanguage, ui } from "@/i18n/ui";
import { LARGE_FILE_BYTES } from "@/lib/fileMetadata";

function render(size: number, batches?: BatchProgress) {
  const children = React.createElement(ParseProgress, { size, batches, onCancel: () => {} });
  return renderToStaticMarkup(React.createElement(I18nProvider, { children }));
}

beforeEach(() => { vi.stubGlobal("React", React); });
afterEach(() => {
  vi.unstubAllGlobals();
  selectLanguage("zh");
});

it("大文件等待提示按大小显示，未知进度时不显示虚构百分比", () => {
  expect(render(LARGE_FILE_BYTES - 1)).not.toContain("文件较大");
  const html = render(LARGE_FILE_BYTES);
  expect(html).toContain("文件较大，解析需要一些时间，请耐心等待。");
  expect(html).toContain('data-state="indeterminate"');
  expect(html).not.toContain("aria-valuenow");
});

it("各语言均按已完成批次计算进度并保留取消按钮", () => {
  for (const lang of supportedLanguages) {
    selectLanguage(lang);
    const html = render(LARGE_FILE_BYTES, { current: 3, total: 10 });
    expect(html).toContain('aria-valuenow="30"');
    expect(html).toContain("3 / 10");
    expect(html).toContain("<button");
    if (lang !== "zh") expect(html).not.toMatch(/文件较大|已完成批次|取消/);
  }
});

it("各语言均显示 DWG 百分比，小图解析慢时也有等待提示", () => {
  for (const lang of supportedLanguages) {
    selectLanguage(lang);
    const slowHint = ui("图纸仍在解析中，请耐心等待。");
    const children = React.createElement(ParseProgress, {
      title: ui("正在解析 DWG 文件..."), percent: 64, slowHint, onCancel: () => {},
    });
    const html = renderToStaticMarkup(React.createElement(I18nProvider, { children }));
    expect(html).toContain('aria-valuenow="64"');
    expect(html).toContain(slowHint);
    expect(html).toContain("<button");
    if (lang !== "zh") expect(html).not.toMatch(/图纸仍在解析中|正在解析 DWG 文件|取消/);
  }
});
