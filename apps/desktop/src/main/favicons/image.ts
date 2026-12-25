/**
 * A site's bytes as a favicon Polaris made: a PNG, JPEG or ICO by its signature, measured before
 * anything decodes it (ADR 0058), then drawn into a new PNG of at most 32px. The site's own bytes
 * never reach the renderer. SVG, and every other format, is refused.
 */
import type { Favicon, FaviconTone } from "../../shared/faviconContract.ts";
import { Malformed } from "../../shared/raster/bytes.ts";
import { measureRaster } from "../../shared/raster/index.ts";
import { icoImage, isIco, type Pixels } from "./ico.ts";

/** Electron's `nativeImage`, or a stand-in in tests; null when it can't decode the bytes. */
export interface IconCodec {
  /** Decodes a PNG or a JPEG, scaled down to fit `side`. */
  readonly decode: (bytes: Uint8Array, side: number) => Pixels | null;
  /** The pixels as a PNG, scaled down to fit `side`. */
  readonly encode: (pixels: Pixels, side: number) => Uint8Array;
}

/** Twice the 16px it is drawn at. */
const SIDE = 32;

const MAX_SIDE = 1024;

const DECODED: ReadonlySet<string> = new Set(["image/png", "image/jpeg"]);

/** How much of an icon has to be dark, or light, to vanish on a ground like it. */
const ALMOST_ALL = 0.9;

/** Null when nothing of the icon shows. */
export const toneOf = ({ bgra }: Pixels): FaviconTone | null => {
  let seen = 0;
  let dark = 0;
  let light = 0;

  for (let at = 0; at < bgra.length; at += 4) {
    const alpha = bgra[at + 3] ?? 0;

    if (alpha < 128) continue;
    const [b = 0, g = 0, r = 0] = bgra.subarray(at, at + 3);
    const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / alpha;

    seen++;

    if (luminance < 0.25) dark++;

    if (luminance > 0.85) light++;
  }

  if (seen === 0) return null;

  if (dark / seen >= ALMOST_ALL) return "dark";

  return light / seen >= ALMOST_ALL ? "light" : "mixed";
};

const raster = (bytes: Uint8Array, codec: IconCodec): Pixels | null => {
  const measure = measureRaster(bytes);

  return measure === null ||
    !DECODED.has(measure.mimeType) ||
    measure.width > MAX_SIDE ||
    measure.height > MAX_SIDE
    ? null
    : codec.decode(bytes, SIDE);
};

const pixelsOf = (bytes: Uint8Array, codec: IconCodec): Pixels | null => {
  if (!isIco(bytes)) return raster(bytes, codec);

  try {
    const image = icoImage(bytes);

    return image.kind === "pixels" ? image.pixels : raster(image.bytes, codec);
  } catch (error) {
    if (error instanceof Malformed) return null;
    throw error;
  }
};

export const faviconOf = (bytes: Uint8Array, codec: IconCodec): Favicon | null => {
  const pixels = pixelsOf(bytes, codec);
  const tone = pixels === null ? null : toneOf(pixels);

  if (pixels === null || tone === null) return null;

  return {
    src: `data:image/png;base64,${Buffer.from(codec.encode(pixels, SIDE)).toString("base64")}`,
    tone,
  };
};
