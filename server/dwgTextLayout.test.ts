import { expect, it } from "vitest";
import { alignIndentedLine } from "@/lib/dwgTextLayout";

const line = () => ({
  textString: "       预览文字 A B",
  position: { x: 0, y: 2 },
  height: 7.33,
  widthFactor: 1,
  rotation: 0,
  horizontalMode: 0,
  verticalMode: 0,
});

it("保留中文单行文字的半角缩进和内部空格，重复处理不累加", () => {
  const text = line();
  alignIndentedLine(text);
  alignIndentedLine(text);
  expect(text.position.x).toBeCloseTo(35);
  expect(text.position.y).toBe(2);
  expect(text.textString).toBe("预览文字 A B");
});

it("缩进跟随文字旋转和宽度因子", () => {
  const text = { ...line(), rotation: Math.PI / 2, widthFactor: 0.8 };
  alignIndentedLine(text);
  expect(text.position.x).toBeCloseTo(0);
  expect(text.position.y).toBeCloseTo(30);
});

it("不改动居中、右对齐、无缩进或非中文标注", () => {
  for (const override of [
    { horizontalMode: 1 },
    { horizontalMode: 2 },
    { verticalMode: 2 },
    { textString: "技术要求" },
    { textString: "   4." },
    { textString: "   " },
  ]) {
    const text = { ...line(), ...override };
    alignIndentedLine(text);
    expect(text).toEqual({ ...line(), ...override });
  }
});
