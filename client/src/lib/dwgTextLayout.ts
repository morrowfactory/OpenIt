import type { AcDbEntityEventArgs, AcDbText } from "@mlightcad/data-model";

// Noto Sans SC 的大写字高为 733/1000 em。中文等宽排版的半角空格占半个 em。
const halfCell = 500 / 733;

type TextLine = Pick<
  AcDbText,
  | "textString"
  | "height"
  | "widthFactor"
  | "rotation"
  | "horizontalMode"
  | "verticalMode"
> & { position: { x: number; y: number } };

export function alignIndentedLine(line: TextLine) {
  if (line.horizontalMode !== 0 || line.verticalMode !== 0) return;
  const indent = /^ +/.exec(line.textString)?.[0];
  if (!indent || !/\p{Script=Han}/u.test(line.textString)) return;

  // 查看器以可见字形的左边界对齐，会抵消起始空格。仅在预览副本中将缩进移到基点。
  const offset = indent.length * halfCell * line.height * line.widthFactor;
  if (
    !Number.isFinite(offset) ||
    offset <= 0 ||
    !Number.isFinite(line.rotation)
  )
    return;
  line.position.x += offset * Math.cos(line.rotation);
  line.position.y += offset * Math.sin(line.rotation);
  line.textString = line.textString.slice(indent.length);
}

export function preserveDwgIndent({ entity }: AcDbEntityEventArgs) {
  for (const item of Array.isArray(entity) ? entity : [entity]) {
    if (item.dxfTypeName === "TEXT") alignIndentedLine(item as AcDbText);
  }
}
