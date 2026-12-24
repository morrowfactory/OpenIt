import { expect, it } from "vitest";
import { readDwgAcDs } from "@/lib/dwgAcDs";

// Synthetic single-page AcDs directory. No customer drawing is kept in tests.
function drawing(change?: (page: Buffer, directory: Buffer) => void) {
  const page = Buffer.alloc(0x7400),
    directory = Buffer.alloc(132);
  const put = (at: number, ...words: number[]) =>
    words.forEach((x, i) => page.writeUInt32LE(x, at + i * 4));
  page.write("jard");
  put(24, 128, 0, 5, 0, 1);
  page.write("\xac\xd5segidx", 128, "latin1");
  function segment(id: number, at: number, size: number, name: string) {
    put(128 + 48 + 12 * id, at, 0, size);
    page.write("\xac\xd5" + name, at, "latin1");
    put(at + 8, id);
  }
  segment(1, 256, 128, "datidx");
  segment(2, 384, 256, "_data_");
  segment(3, 640, 128, "blob01");
  segment(4, 768, 128, "blob01");
  put(304, 2, 0, 2, 0, 0, 2, 20);
  put(420, 6);
  put(432, 20, 1, 0x123, 0, 0, 20, 1, 0xabc, 0, 40);
  put(480, 16);
  page.write("ACIS BinaryFile1", 484);
  put(520, 0xbb106bb1, 16, 0, 2);
  put(556, 3, 8, 4, 8);
  put(712, 8);
  page.write("ASM Bina", 720);
  put(824, 8);
  put(840, 8);
  page.write("ryFile42", 848);

  // R2004 literal-only stream, including extended literal length.
  function compress(data: Buffer) {
    const length = data.length - 18;
    return Buffer.concat([
      Buffer.alloc(1 + Math.floor(length / 255)),
      Buffer.from([length % 255]),
      data,
      Buffer.from([17]),
    ]);
  }
  const body = compress(page);
  directory.write("AcDb:AcDsPrototype_1b", 52);
  for (const [at, value] of [
    [20, 896],
    [28, 1],
    [32, page.length],
    [44, 13],
    [120, body.length],
  ]) {
    directory.writeUInt32LE(value, at);
  }
  change?.(page, directory);
  const info = compress(directory);
  const dir = Math.ceil((288 + body.length) / 32) * 32;
  const file = Buffer.alloc(dir + 20 + info.length);
  file.write("AC1027");
  [0x4163043b, 13, body.length, 0, 0].forEach((x, i) =>
    file.writeUInt32LE(x ^ 0x4164536b ^ 256, 256 + 4 * i)
  );
  compress(page).copy(file, 288);
  [0x4163003b, directory.length, info.length, 2].forEach((x, i) =>
    file.writeUInt32LE(x, dir + 4 * i)
  );
  info.copy(file, dir + 20);
  return file.buffer as ArrayBuffer;
}

it("按十六进制句柄分别恢复内联 ACIS 与分块 ASM 实体", () => {
  const records = readDwgAcDs(drawing());
  expect(
    [...records].map(([key, bytes]) => [key, Buffer.from(bytes).toString()])
  ).toEqual([
    ["123", "ACIS BinaryFile1"],
    ["ABC", "ASM BinaryFile42"],
  ]);
});

it("截断文件、超额分配、越界索引和损坏的分块均回退到普通预览", () => {
  for (const file of [
    drawing().slice(0, -10),
    drawing((_, dir) => dir.writeUInt32LE(0xffffffff, 20)),
    drawing(page => page.writeUInt32LE(0xffffffff, 328)),
    drawing(page => page.writeUInt32LE(100, 560)),
    drawing(page => page.writeUInt32LE(0, 824)),
  ])
    expect(readDwgAcDs(file).size).toBe(0);
});
