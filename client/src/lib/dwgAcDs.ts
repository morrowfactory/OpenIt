// AutoCAD 2013+ can store solid/surface bodies outside the entity, in AcDs.
// This fallback only reads the R2004 page format and AcDs SAB records.
// Leave normal DWG decoding and drawings without external bodies to LibreDWG.
const MAX_BYTES = 64 * 1024 * 1024;
const PAGE = 0x7400;

function check(valid: boolean) {
  if (!valid) throw new Error("Invalid DWG AcDs data");
}

function matches(bytes: Uint8Array, at: number, text: string) {
  for (let i = 0; i < text.length; i++) {
    if (bytes[at + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

// R2004 pages use literals and backwards copies. The wrapper does not export
// LibreDWG's decompressor. Neither literals nor matches may cross a page.
function expand(src: Uint8Array, dst: Uint8Array) {
  let i = 0,
    j = 0;
  function extended(base: number) {
    while (src[i] === 0) {
      i++;
      base += 255;
    }
    return base + src[i++];
  }
  function literal(n: number) {
    check(i + n <= src.length && j + n <= dst.length);
    dst.set(src.subarray(i, i + n), j);
    i += n;
    j += n;
  }
  while (i < src.length) {
    const op = src[i++];
    if (op === 0x11) break;
    if (op < 16) {
      literal((op || extended(15)) + 3);
      continue;
    }
    let length, distance, tail;
    if (op >= 64) {
      length = (op >> 4) - 1;
      distance = 1 + ((op >> 2) & 3) + (src[i++] << 2);
      tail = op & 3;
    } else {
      const mask = op >= 32 ? 31 : 7;
      length = (op & mask || extended(mask)) + 2;
      const word = src[i++] | (src[i++] << 8);
      distance = (word >> 2) + (op >= 32 ? 1 : 0x4000 + ((op & 8) << 11));
      tail = word & 3;
    }
    check(i <= src.length && distance <= j && j + length <= dst.length);
    for (let k = 0; k < length; k++, j++) dst[j] = dst[j - distance];
    literal(tail);
  }
  check(j === dst.length);
}

function section(file: ArrayBuffer) {
  const view = new DataView(file);
  const u32 = (p: number) => view.getUint32(p, true);
  // System and data pages start on 32-byte boundaries. Match only the pages
  // listed in the section directory. Incremental saves can leave old copies.
  let dir = 0;
  for (let p = 256; p + 20 <= file.byteLength; p += 32) {
    if (u32(p) === 0x4163003b) dir = p;
  }
  check(
    dir !== 0 &&
      u32(dir + 4) <= 2 ** 20 &&
      u32(dir + 8) <= 2 ** 21 &&
      u32(dir + 12) === 2
  );
  const info = new Uint8Array(u32(dir + 4));
  expand(new Uint8Array(file, dir + 20, u32(dir + 8)), info);
  const table = new DataView(info.buffer);
  const field = (p: number) => table.getUint32(p, true);
  let pos = 20;
  while (!matches(info, pos + 32, "AcDb:AcDsPrototype_1b")) {
    check(pos + 96 <= info.length);
    pos += 96 + 16 * field(pos + 8);
  }
  const size = field(pos),
    count = field(pos + 8),
    id = field(pos + 24);
  check(size > 0 && size <= MAX_BYTES && field(pos + 4) === 0);
  check(
    field(pos + 12) === PAGE && count > 0 && count <= Math.ceil(size / PAGE)
  );
  const offsets = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const at = pos + 96 + i * 16;
    const offset = field(at + 8);
    check(
      offset < size &&
        offset % PAGE === 0 &&
        !offsets.has(offset) &&
        field(at + 12) === 0
    );
    offsets.set(offset, field(at + 4));
  }
  const bytes = new Uint8Array(Math.ceil(size / PAGE) * PAGE);
  for (let p = 256; p + 32 <= file.byteLength; p += 32) {
    const mask = 0x4164536b ^ p;
    if ((u32(p) ^ mask) !== 0x4163043b || (u32(p + 4) ^ mask) !== id) continue;
    const length = u32(p + 8) ^ mask;
    const offset = u32(p + 16) ^ mask;
    if (offsets.get(offset) !== length) continue;
    check(length > 0 && length <= PAGE * 2);
    expand(
      new Uint8Array(file, p + 32, length),
      bytes.subarray(offset, offset + PAGE)
    );
    offsets.delete(offset);
  }
  check(!offsets.size && matches(bytes, 0, "jard"));
  return bytes.subarray(0, size);
}

function readRecords(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u32 = (p: number) => view.getUint32(p, true);
  const table = u32(24);
  check(
    matches(bytes, table, "\xac\xd5segidx") &&
      table + 48 + u32(32) * 12 <= bytes.length
  );
  function segment(id: number, type: string) {
    check(id < u32(32));
    const entry = table + 48 + id * 12;
    const pos = u32(entry),
      end = pos + u32(entry + 8);
    check(end <= bytes.length && pos + 48 <= end && u32(pos + 8) === id);
    check(matches(bytes, pos, "\xac\xd5" + type));
    return { pos, end };
  }
  // Large SAB records are stored as one or more blob pages.
  function blob(at: number, end: number, size: number) {
    const n = u32(at + 12);
    check(size > 0 && n > 0 && n <= 128 && at + 36 + 8 * n <= end);
    const data = new Uint8Array(size);
    let written = 0;
    for (let i = 0; i < n; i++) {
      const ref = at + 36 + i * 8;
      const part = segment(u32(ref), "blob01");
      const len = u32(ref + 4);
      check(
        len > 0 && len === u32(part.pos + 72) && part.pos + 80 + len <= part.end
      );
      check(u32(part.pos + 56) === written && written + len <= size);
      data.set(bytes.subarray(part.pos + 80, part.pos + 80 + len), written);
      written += len;
    }
    check(written === size);
    return data;
  }
  const index = segment(u32(40), "datidx");
  const count = u32(index.pos + 48);
  check(index.pos + 52 + count * 12 <= index.end && count <= 500000);
  let remaining = MAX_BYTES;
  const records = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const ref = index.pos + 52 + i * 12;
    const id = u32(ref + 4);
    if (!id) continue;
    const { pos, end } = segment(id, "_data_");
    const item = pos + 48 + u32(ref + 8);
    const start = pos + 16 * u32(pos + 36);
    check(item + 20 <= start && start <= end);
    if (u32(item) !== 20 || u32(item + 4) !== 1) continue;
    const at = start + u32(item + 16);
    check(at + 4 <= end);
    const external = u32(at) === 0xbb106bb1;
    const size = u32(at + (external ? 4 : 0));
    check(size <= remaining && (external || at + 4 + size <= end));
    remaining -= size;
    const data = external
      ? blob(at, end, size)
      : bytes.subarray(at + 4, at + 4 + size);
    if (
      !matches(data, 0, "ACIS BinaryFile") &&
      !matches(data, 0, "ASM BinaryFile4")
    )
      continue;
    const handle = view
      .getBigUint64(item + 8, true)
      .toString(16)
      .toUpperCase();
    check(records.size < 16384 && !records.has(handle));
    records.set(handle, data);
  }
  return records;
}

/** Read missing SAB bodies keyed by DWG handle. Unsupported layouts fall back to normal preview. */
export function readDwgAcDs(file: ArrayBuffer): Map<string, Uint8Array> {
  try {
    const bytes = new Uint8Array(file);
    if (matches(bytes, 0, "AC1027") || matches(bytes, 0, "AC1032")) {
      return readRecords(section(file));
    }
  } catch {
    // Never let malformed optional modeler data prevent a 2D preview.
  }
  return new Map();
}
