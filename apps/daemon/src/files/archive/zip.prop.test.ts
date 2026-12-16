import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { header, descriptor, endRecord } from "./zip.ts";

const boundary = gen.oneOf(
  gen.constantFrom(0, 1, 0xffff_fffe, 0xffff_ffff, 0x1_0000_0000),
  gen.int({ min: 0, max: 0x1_ffff_ffff })
);

propTest(
  "a ZIP reader recovers sizes and offsets across the ZIP64 boundary",
  property(boundary, boundary, (size, offset) => {
    const entry = { name: "nested/世界", size, offset, crc: 0x76543210, mode: 0o644, modified: 0 };
    const central = header(entry, true);
    const nameLength = central.readUInt16LE(28);
    expect(central.toString("utf8", 46, 46 + nameLength)).toBe(entry.name);
    const extra = central.subarray(46 + nameLength);
    expect(extra.length).toBe(central.readUInt16LE(30));
    let cursor = 4;

    const field = (at: number) => {
      const value = central.readUInt32LE(at);

      if (value !== 0xffff_ffff) return value;
      expect(extra.readUInt16LE(0)).toBe(1);
      const wide = extra.readBigUInt64LE(cursor);
      cursor += 8;

      return Number(wide);
    };

    expect([field(24), field(20), field(42)]).toEqual([size, size, offset]);
    const trailer = descriptor(entry);
    expect(trailer.readUInt32LE(4)).toBe(entry.crc);
    expect(
      trailer.length === 24 ? Number(trailer.readBigUInt64LE(16)) : trailer.readUInt32LE(12)
    ).toBe(size);
    const start = offset + size;
    const end = endRecord(1, start, central.length);
    const index = end.readUInt32LE(end.length - 6);
    expect(index === 0xffff_ffff ? Number(end.readBigUInt64LE(48)) : index).toBe(start);
  })
);
