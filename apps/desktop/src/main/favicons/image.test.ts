import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { icoImage, type Pixels } from "./ico.ts";
import { faviconOf, type IconCodec, toneOf } from "./image.ts";

const u16 = (n: number) => [n & 255, n >> 8];

const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)];

interface IcoEntry {
  readonly side: number;
  readonly depth?: number;
  readonly bytes: ReadonlyArray<number>;
}

const ico = (entries: ReadonlyArray<IcoEntry>) => {
  let offset = 6 + entries.length * 16;

  const table = entries.flatMap(({ side, depth = 32, bytes }) => {
    const row = [side % 256, side % 256, 0, 0, 1, 0, ...u16(depth), ...u32(bytes.length)];
    const entry = [...row, ...u32(offset)];

    offset += bytes.length;

    return entry;
  });

  return new Uint8Array([
    0,
    0,
    1,
    0,
    ...u16(entries.length),
    ...table,
    ...entries.flatMap((e) => e.bytes),
  ]);
};

/** A bitmap as an icon holds it: its header says twice the height, for the mask below. */
const dib = (width: number, height: number, depth: number, rest: ReadonlyArray<number>) => [
  ...u32(40),
  ...u32(width),
  ...u32(height * 2),
  ...u16(1),
  ...u16(depth),
  ...Array.from({ length: 24 }, () => 0),
  ...rest,
];

const chunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  const crc = Buffer.alloc(4);

  size.writeUInt32BE(data.length);
  crc.writeUInt32BE(Bun.hash.crc32(body));

  return Buffer.concat([size, body, crc]);
};

const png = (side: number) => {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 6], 8);

  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((side * 4 + 1) * side))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

const pixelsIn = (bytes: Uint8Array): Pixels => {
  const image = icoImage(bytes);

  if (image.kind === "png") throw new Error("expected a bitmap");

  return image.pixels;
};

describe("icoImage", () => {
  test("32-bit rows run bottom to top, and come out premultiplied", () => {
    const bytes = dib(1, 2, 32, [10, 20, 30, 255, 200, 100, 50, 128, ...u32(0), ...u32(0)]);

    expect([...pixelsIn(ico([{ side: 1, bytes }])).bgra]).toEqual([
      100, 50, 25, 128, 10, 20, 30, 255,
    ]);
  });

  test("24-bit colour takes its transparency from the mask", () => {
    const row = [1, 2, 3, 4, 5, 6, 0, 0];

    expect([
      ...pixelsIn(ico([{ side: 2, bytes: dib(2, 1, 24, [...row, 0b0100_0000, 0, 0, 0]) }])).bgra,
    ]).toEqual([1, 2, 3, 255, 0, 0, 0, 0]);
  });

  test("32-bit colour that leaves its alpha empty takes the mask's too", () => {
    const bytes = dib(1, 1, 32, [9, 8, 7, 0, ...u32(0)]);

    expect([...pixelsIn(ico([{ side: 1, bytes }])).bgra]).toEqual([9, 8, 7, 255]);
  });

  test.each([
    [1, 0b0100_0000],
    [4, 0b0000_0001],
  ])("%d-bit pixels read their palette from the high bits", (depth, packed) => {
    const palette = Array.from({ length: 2 ** depth }, (_, n) => [n * 50, 0, 0, 0]).flat();
    const bytes = dib(2, 1, depth, [...palette, packed, 0, 0, 0, ...u32(0)]);

    expect([...pixelsIn(ico([{ side: 2, bytes }])).bgra]).toEqual([0, 0, 0, 255, 50, 0, 0, 255]);
  });

  test("picks the smallest image of 32px or more, else the largest", () => {
    const at = (side: number) => ({ side, bytes: [...png(side)] });

    const picked = (sides: ReadonlyArray<number>) => {
      const image = icoImage(ico(sides.map(at)));

      return image.kind === "png"
        ? new DataView(image.bytes.buffer, image.bytes.byteOffset).getUint32(16)
        : null;
    };

    expect(picked([16, 256, 48, 32])).toBe(32);
    expect(picked([16, 24])).toBe(24);
    expect(picked([256, 48])).toBe(48);
  });
});

const solid = (...bgra: ReadonlyArray<number>): Pixels => ({
  width: 1,
  height: 1,
  bgra: new Uint8Array(bgra),
});

/** Stands in for `nativeImage`: a grey pixel for whatever decodes, "drawn" for what it encodes. */
const codec: IconCodec = {
  decode: () => solid(128, 128, 128, 255),
  encode: () => new TextEncoder().encode("drawn"),
};

const drawn = { src: `data:image/png;base64,${btoa("drawn")}`, tone: "mixed" };

describe("faviconOf", () => {
  test("a PNG, and an ICO holding one, are drawn anew", () => {
    expect(faviconOf(png(16), codec)).toMatchObject(drawn);
    expect(faviconOf(ico([{ side: 16, bytes: [...png(16)] }]), codec)).toMatchObject(drawn);
  });

  test.each([
    ["an HTML page", "<!doctype html><title>Not found</title>"],
    ["SVG", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ["a PNG's first bytes only", "\x89PNG\r\n\x1a\n"],
    ["a GIF", "GIF89a\x01\x00\x01\x00\x00\x00\x00;"],
    [
      "an icon whose image lies outside it",
      "\x00\x00\x01\x00\x01\x00\x10\x10\x00\x00\x01\x00\x20\x00\xff\xff\xff\xff\x16\x00\x00\x00",
    ],
    ["nothing", ""],
  ])("refuses %s", (_, text) => {
    expect(faviconOf(Buffer.from(text, "latin1"), codec)).toBeNull();
  });

  test("refuses a canvas over 1024px before it is decoded", () => {
    expect(faviconOf(png(1024), codec)).toMatchObject(drawn);
    expect(
      faviconOf(png(1025), {
        ...codec,
        decode: () => {
          throw new Error("decoded");
        },
      })
    ).toBeNull();
  });

  test("an icon with nothing to see is no icon", () => {
    const bytes = dib(1, 1, 24, [0, 0, 0, 0, 0b1000_0000, 0, 0, 0]);

    expect(faviconOf(ico([{ side: 1, bytes }]), codec)).toBeNull();
  });
});

test("toneOf names icons that would vanish on a ground like them", () => {
  expect(toneOf(solid(20, 20, 20, 255))).toBe("dark");
  expect(toneOf(solid(250, 250, 250, 255))).toBe("light");
  // White at 60%, premultiplied: still a light icon.
  expect(toneOf(solid(153, 153, 153, 153))).toBe("light");
  expect(toneOf(solid(200, 60, 40, 255))).toBe("mixed");
});
