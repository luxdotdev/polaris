import { describe, expect, test } from "bun:test";
import {
  asciiByte,
  CHUNK_BYTES,
  chunkOffset,
  chunkRange,
  ChunkCache,
  formatRow,
  offsetLabel,
  parseOffset,
  scrollGeometry,
} from "./model.ts";

describe("hex formatting", () => {
  test("formats the last row with aligned EOF padding and printable ASCII only", () => {
    const row = formatRow(new Uint8Array([0, 31, 32, 65, 126, 127, 255]));
    expect(row.hex).toBe("00 1f 20 41 7e 7f ff                           ");
    expect(row.ascii).toBe(".. A~..         ");
    expect(asciiByte(9)).toBe(".");
    expect(formatRow(new Uint8Array()).ascii).toBe("                ");
  });
  test("widens offsets beyond 4 GiB without truncating", () => {
    expect(offsetLabel(16, 256)).toBe("00000010");
    expect(offsetLabel(0x1_0000_0010, 0x2_0000_0000)).toBe("100000010");
    expect(offsetLabel(0, 0)).toBe("00000000");
  });
  test("accepts only safe offsets inside the file", () => {
    expect(parseOffset("0x100000000", 8_000_000_000)).toBe(4_294_967_296);
    expect(parseOffset(" 17 ", 18)).toBe(17);

    for (const input of ["", "-1", "18", "1.5", "0x", "1e1", "9007199254740993"])
      expect(parseOffset(input, 18)).toBeNull();
  });
});

describe("bounded chunking", () => {
  test("aligns ranges across a chunk boundary and clamps EOF", () => {
    expect(chunkOffset(65_537)).toBe(65_536);
    expect(chunkRange(65_520, 65_568, 65_540)).toEqual([0, 65_536]);
    expect(chunkRange(0, 100, 0)).toEqual([]);
    expect(chunkRange(4_294_967_280, 4_294_967_312, 5_000_000_000)).toEqual([
      4_294_901_760, 4_294_967_296,
    ]);
  });
  test("evicts least recently used bytes, including after replacement", () => {
    const cache = new ChunkCache(2);
    cache.set(0, new Uint8Array([1]));
    cache.set(CHUNK_BYTES, new Uint8Array([2]));
    expect(cache.get(0)).toEqual(new Uint8Array([1]));
    cache.set(CHUNK_BYTES * 2, new Uint8Array([3]));
    expect(cache.get(CHUNK_BYTES)).toBeUndefined();
    cache.set(0, new Uint8Array([4, 5]));
    expect(cache.byteLength).toBe(3);

    for (let index = 3; index < 100; index++)
      cache.set(index * CHUNK_BYTES, new Uint8Array(CHUNK_BYTES));
    expect(cache.byteLength).toBe(131_072);
  });
  test("keeps layout bounded and reaches the final row of an 8 GiB file", () => {
    expect(scrollGeometry(8 * 1024 ** 3, 560, 28)).toEqual({
      rows: 536_870_912,
      visible: 20,
      last: 536_870_892,
      extent: 8_000_000,
    });
    expect(scrollGeometry(0, 560, 28).last).toBe(0);
  });
});
