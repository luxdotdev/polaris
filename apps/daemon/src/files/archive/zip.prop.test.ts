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
    const local = header(entry, false);
    expect(local.readUInt16LE(6) & 8).toBe(8);
    expect(local.readUInt32LE(14)).toBe(0);

    if (size < 0xffff_ffff) {
      expect(local.readBigUInt64LE(18)).toBe(0n);
    } else {
      expect(local.readBigUInt64LE(18)).toBe(0xffff_ffff_ffff_ffffn);
      const extra = local.subarray(30 + local.readUInt16LE(26));
      expect(extra.readUInt16LE(0)).toBe(1);
      expect(extra.readBigUInt64LE(4)).toBe(0n);
      expect(extra.readBigUInt64LE(12)).toBe(0n);
    }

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
  }).example([1, 0])
);

propTest(
  "a ZIP64 reader follows the locator even when only the entry count overflows",
  property(
    gen.constantFrom(1, 65_534, 65_535, 65_536, 100_000),
    boundary,
    boundary,
    (count, offset, size) => {
      const end = endRecord(count, offset, size);
      const classic = end.subarray(-22);
      expect(classic.readUInt32LE(0)).toBe(0x06054b50);
      const entries = classic.readUInt16LE(10);
      const bytes = classic.readUInt32LE(12);
      const start = classic.readUInt32LE(16);

      if (entries !== 0xffff && bytes !== 0xffff_ffff && start !== 0xffff_ffff) {
        expect([entries, bytes, start]).toEqual([count, size, offset]);

        return;
      }

      // APPNOTE 4.3.14–16: the locator immediately precedes the classic end on the same disk.
      const locator = end.subarray(-42, -22);
      expect(locator.readUInt32LE(0)).toBe(0x07064b50);
      expect(locator.readUInt32LE(4)).toBe(0);
      expect(locator.readUInt32LE(16)).toBe(1);
      const position = Number(locator.readBigUInt64LE(8)) - (offset + size);
      expect(end.readUInt32LE(position)).toBe(0x06064b50);
      expect(end.readBigUInt64LE(position + 4)).toBe(44n);
      expect(end.readBigUInt64LE(position + 16)).toBe(0n);
      expect(end.readBigUInt64LE(position + 24)).toBe(BigInt(count));
      expect(end.readBigUInt64LE(position + 32)).toBe(BigInt(count));
      expect(end.readBigUInt64LE(position + 40)).toBe(BigInt(size));
      expect(end.readBigUInt64LE(position + 48)).toBe(BigInt(offset));
    }
  ).example([65_536, 2_000_000, 3_000_000])
);
