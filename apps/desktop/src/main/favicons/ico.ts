/**
 * Reads the image to draw at 32px out of an `.ico`, which Electron can't decode: an embedded PNG
 * as it is, or an uncompressed bitmap as premultiplied BGRA, the order `nativeImage` takes.
 */
import { Bytes, malformed } from "../../shared/raster/bytes.ts";

export interface Pixels {
  readonly width: number;
  readonly height: number;
  /** Premultiplied BGRA, rows top to bottom. */
  readonly bgra: Uint8Array;
}

export type IcoImage =
  | { readonly kind: "png"; readonly bytes: Uint8Array }
  | { readonly kind: "pixels"; readonly pixels: Pixels };

const MAX_IMAGES = 32;

const TARGET = 32;

export const isPng = (bytes: Uint8Array) => new Bytes(bytes).is(0, "\x89PNG\r\n\x1a\n");

export const isIco = (bytes: Uint8Array) => new Bytes(bytes).is(0, "\x00\x00\x01\x00");

interface Entry {
  readonly side: number;
  readonly depth: number;
  readonly bytes: Uint8Array;
}

const entriesOf = (data: Bytes): ReadonlyArray<Entry> => {
  const count = Math.min(data.u16le(4), MAX_IMAGES);

  return Array.from({ length: count }, (_, n) => {
    const at = 6 + n * 16;
    const size = data.u32le(at + 8);
    const offset = data.u32le(at + 12);

    if (!data.has(offset, size)) return malformed();

    return {
      side: data.u8(at) === 0 ? 256 : data.u8(at),
      depth: data.u16le(at + 6),
      bytes: data.data.subarray(offset, offset + size),
    };
  });
};

/** The smallest image of 32px or more, else the largest; the deeper of two the same size. */
const best = (entries: ReadonlyArray<Entry>): Entry => {
  const distance = ({ side }: Entry) => (side >= TARGET ? side : 1000 - side);

  return (
    [...entries].sort((a, b) => distance(a) - distance(b) || b.depth - a.depth)[0] ?? malformed()
  );
};

const HEADER = 40;

const bitmapOf = (bytes: Uint8Array): Pixels => {
  const data = new Bytes(bytes);
  const header = data.u32le(0);
  const width = data.u32le(4);
  // The height covers the colours and the transparency mask under them.
  const height = data.u32le(8) / 2;
  const depth = data.u16le(14);

  if (
    header < HEADER ||
    data.u32le(16) !== 0 ||
    ![1, 4, 8, 24, 32].includes(depth) ||
    !(width >= 1 && width <= 256) ||
    !(Number.isInteger(height) && height >= 1 && height <= 256)
  )
    return malformed();
  const colours = depth > 8 ? 0 : data.u32le(32) || 2 ** depth;
  const palette = header;
  const pixels = palette + colours * 4;
  const stride = Math.ceil((width * depth) / 32) * 4;
  const mask = pixels + stride * height;
  const maskStride = Math.ceil(width / 32) * 4;
  const bgra = new Uint8Array(width * height * 4);

  /** Where a pixel's blue byte is: in the row itself, or in the palette. */
  const colourAt = (row: number, x: number) => {
    if (depth > 8) return row + (x * depth) / 8;
    const bit = x * depth;
    const byte = data.u8(row + (bit >> 3));
    const index = (byte >> (8 - depth - (bit & 7))) & (2 ** depth - 1);

    return index < colours ? palette + index * 4 : malformed();
  };

  const each = (visit: (at: number, x: number, line: number) => void) => {
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) visit((y * width + x) * 4, x, height - 1 - y);
  };

  let translucent = false;

  each((at, x, line) => {
    const from = colourAt(pixels + line * stride, x);
    const alpha = depth === 32 ? data.u8(from + 3) : 0;

    for (let c = 0; c < 3; c++) bgra[at + c] = data.u8(from + c);
    bgra[at + 3] = alpha;
    translucent ||= alpha > 0;
  });

  // Without an alpha channel in use, the one-bit mask says what is see-through.
  if (!translucent)
    each((at, x, line) => {
      const see = (data.u8(mask + line * maskStride + (x >> 3)) >> (7 - (x & 7))) & 1;

      bgra[at + 3] = see === 1 ? 0 : 255;
    });

  for (let at = 0; at < bgra.length; at += 4)
    for (let c = 0; c < 3; c++)
      bgra[at + c] = Math.round(((bgra[at + c] ?? 0) * (bgra[at + 3] ?? 0)) / 255);

  return { width, height, bgra };
};

/** Throws `Malformed` on anything it can't read exactly. */
export const icoImage = (bytes: Uint8Array): IcoImage => {
  const chosen = best(entriesOf(new Bytes(bytes))).bytes;

  return isPng(chosen)
    ? { kind: "png", bytes: chosen }
    : { kind: "pixels", pixels: bitmapOf(chosen) };
};
