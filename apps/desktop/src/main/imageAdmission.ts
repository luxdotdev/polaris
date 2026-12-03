import { admitRaster } from "../shared/raster/index.ts";
import { PREVIEW_IMAGE_MAX_BYTES, PREVIEW_IMAGE_MAX_DECODED_BYTES } from "../shared/languages.ts";

interface Size {
  readonly width: number;
  readonly height: number;
}

const bounded = (width: number, height: number): Size => {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width * height * 8 > PREVIEW_IMAGE_MAX_DECODED_BYTES
  )
    throw new Error("Image exceeds the preview decode limit");

  return { width, height };
};

/** Measure before handing bytes to Chromium, including every animated frame. */
export const imageAdmission = (bytes: Uint8Array, mime: string): Size & { mimeType: string } => {
  if (bytes.length > PREVIEW_IMAGE_MAX_BYTES)
    throw new Error("Image exceeds the preview file limit");
  const raster = admitRaster(bytes);

  if (raster.kind === "admitted") return raster.measure;

  if (raster.kind === "too-large") throw new Error("Image exceeds the preview decode limit");

  if (mime === "image/svg+xml") return { ...svgSize(bytes), mimeType: mime };
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.length >= 54 && data.getUint16(0) === 0x424d && data.getUint32(14, true) >= 40) {
    if (![0, 3, 6].includes(data.getUint32(30, true)))
      throw new Error("Unsupported bitmap encoding");

    return {
      ...bounded(data.getInt32(18, true), Math.abs(data.getInt32(22, true))),
      mimeType: "image/bmp",
    };
  }

  if (bytes.length >= 6 && data.getUint32(0, true) === 0x10000)
    return { ...iconSize(bytes, data), mimeType: "image/x-icon" };
  throw new Error("Polaris can't preview this image");
};

const iconSize = (bytes: Uint8Array, data: DataView): Size => {
  const count = data.getUint16(4, true);

  if (count === 0 || bytes.length < 6 + count * 16) throw new Error("Invalid icon");
  let largest = { width: 0, height: 0 };
  let cost = 0;

  for (let i = 0; i < count; i++) {
    const entry = 6 + i * 16;
    const width = bytes[entry] || 256;
    const height = bytes[entry + 1] || 256;
    const length = data.getUint32(entry + 8, true);
    const offset = data.getUint32(entry + 12, true);

    if (offset + length > bytes.length || length < 40) throw new Error("Invalid icon");
    const embedded = admitRaster(bytes.subarray(offset, offset + length));

    if (embedded.kind === "admitted") cost += embedded.measure.decodedBytes;
    else {
      if (
        data.getUint32(offset, true) !== 40 ||
        data.getInt32(offset + 4, true) !== width ||
        Math.abs(data.getInt32(offset + 8, true)) !== height * 2 ||
        data.getUint32(offset + 16, true) !== 0
      )
        throw new Error("Unsupported icon encoding");
      cost += width * height * 8;
    }

    if (cost > PREVIEW_IMAGE_MAX_DECODED_BYTES)
      throw new Error("Image exceeds the preview decode limit");

    if (width * height > largest.width * largest.height) largest = bounded(width, height);
  }

  return largest;
};

const svgSize = (bytes: Uint8Array): Size => {
  // SVG is only served to <img>'s secure static image context, which disables scripts and external resources.
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const root = /<svg\b([^>]*)>/i.exec(text)?.[1];

  if (root === undefined) throw new Error("Invalid SVG");

  const viewBox = /\bviewBox\s*=\s*["']([^"']*)["']/
    .exec(root)?.[1]
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);

  const dimension = (name: string, fallback: number) => {
    const value = new RegExp(`\\b${name}\\s*=\\s*["']([0-9.]+)(?:px)?["']`).exec(root)?.[1];

    return value === undefined ? fallback : Number(value);
  };

  return bounded(dimension("width", viewBox?.[2] ?? 300), dimension("height", viewBox?.[3] ?? 150));
};
