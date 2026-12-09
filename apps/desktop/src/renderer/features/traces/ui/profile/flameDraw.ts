/**
 * Paints the flame chart (DESIGN.md, Traces → Profile): frames 22, 20 or 16px tall by density, tinted by where their code
 * lives, the selected one filled `text-default` with its label in the ground colour, and the trace's
 * overlapping range as a line above the frames. Only frames at least half a pixel wide are drawn.
 */
import type { ProfileDetail } from "@polaris/protocol";
import { eachVisibleFrame, type FlameLayout, type FlameWindow } from "../../model/profile/flame.ts";
import { placeLabel } from "../../model/profile/labels.ts";
import { originsOf, type Origin } from "../../model/profile/origin.ts";
import type { MsRange } from "../../model/profile/overlap.ts";

/** Frame heights by density (Calm, Balanced, Compact); Compact labels drop to 10px. */
export const FRAMES = { calm: 22, balanced: 20, compact: 16 } as const;

export const FRAME = FRAMES.balanced;

export const FRAME_GAP = 2;

/** The strip above the frames that holds the overlapping range's line. */
export const MARK_STRIP = 6;

export const LEVEL = FRAME + FRAME_GAP;

const LABEL_PAD = 6;

type Rgb = readonly [number, number, number];

/**
 * Frame fills keep each `flame-*` token's OKLCH hue (chroma scaled by `chroma`) at a set lightness,
 * stepping by function; text-default labels keep 4.5:1 on every one. Idle is a faint panel mix.
 * Light dependency chroma is cut so its palest shade stays in sRGB rather than clipping its hue.
 */
const FILLS: Record<
  "dark" | "light",
  Record<Origin, { lightness: ReadonlyArray<number>; chroma: number }>
> = {
  dark: {
    own: { lightness: [0.46, 0.48, 0.5], chroma: 1.6 },
    dependency: { lightness: [0.46, 0.48, 0.5], chroma: 1.6 },
    runtime: { lightness: [0.33, 0.35, 0.37], chroma: 1 },
    idle: { lightness: [], chroma: 1 },
  },
  light: {
    own: { lightness: [0.84, 0.86, 0.88], chroma: 1 },
    dependency: { lightness: [0.84, 0.86, 0.88], chroma: 0.85 },
    runtime: { lightness: [0.9, 0.915, 0.93], chroma: 1 },
    idle: { lightness: [], chroma: 1 },
  },
};

/** How much of the idle token goes into the panel; light needs more to read as a box on white. */
const IDLE_MIX = { dark: 0.08, light: 0.2 };

const toLinear = (c: number) => {
  const v = c / 255;

  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

const toByte = (v: number) => {
  const c = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;

  return Math.round(Math.min(255, Math.max(0, c * 255)));
};

const oklchOf = (rgb: Rgb) => {
  const [r, g, b] = [toLinear(rgb[0]), toLinear(rgb[1]), toLinear(rgb[2])];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  return { chroma: Math.hypot(a, bb), hue: Math.atan2(bb, a) };
};

const rgbOfOklch = (lightness: number, chroma: number, hue: number): Rgb => {
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;

  return [
    toByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
};

const css = ([r, g, b]: Rgb) => `rgb(${r}, ${g}, ${b})`;

/** An origin's frame fills from its resolved token and the panel, for the dark or light look. */
export const frameShades = (origin: Origin, token: Rgb, panel: Rgb, dark: boolean): string[] => {
  const look = dark ? "dark" : "light";

  if (origin === "idle") {
    const p = IDLE_MIX[look];
    const mix = (i: 0 | 1 | 2) => Math.round(token[i] * p + panel[i] * (1 - p));

    return [css([mix(0), mix(1), mix(2)])];
  }

  const { lightness, chroma } = FILLS[look][origin];
  const { chroma: c, hue } = oklchOf(token);

  return lightness.map((l) => css(rgbOfOklch(l, c * chroma, hue)));
};

export interface Palette {
  readonly fills: Readonly<Record<Origin, ReadonlyArray<string>>>;
  readonly selected: string;
  readonly label: string;
  readonly selectedLabel: string;
  readonly mark: string;
  /** The label font's family; its size follows the frame height. */
  readonly family: string;
  readonly dark: boolean;
}

/** The fill a swatch and the minimap use for `origin`: its strongest step in this look. */
export const swatchOf = (palette: Palette, origin: Origin): string => {
  const shades = palette.fills[origin];

  return (palette.dark ? shades.at(-1) : shades[0]) ?? "";
};

/** A resolved `rgb(r, g, b)` as its channels. */
const channels = (rgb: string): Rgb => {
  const [r = 0, g = 0, b = 0] = (rgb.match(/[\d.]+/g) ?? []).map(Number);

  return [r, g, b];
};

/** CSS colours (custom properties, light-dark()) resolved to what the canvas can paint. */
export const paletteOf = (probe: HTMLElement): Palette => {
  const resolve = (colour: string) => {
    probe.style.color = colour;

    return getComputedStyle(probe).color;
  };

  const panel = channels(resolve("var(--color-panel)"));
  const dark = 0.2126 * panel[0] + 0.7152 * panel[1] + 0.0722 * panel[2] < 128;

  const shades = (origin: Origin) =>
    frameShades(origin, channels(resolve(`var(--color-flame-${origin})`)), panel, dark);

  return {
    fills: {
      own: shades("own"),
      dependency: shades("dependency"),
      runtime: shades("runtime"),
      idle: shades("idle"),
    },
    selected: resolve("var(--color-text-default)"),
    label: resolve("var(--color-text-default)"),
    selectedLabel: resolve("var(--color-panel)"),
    mark: resolve("var(--color-text-strong)"),
    family: getComputedStyle(probe).fontFamily,
    dark,
  };
};

export interface Scene {
  readonly detail: ProfileDetail;
  readonly layout: FlameLayout;
  readonly window: FlameWindow;
  readonly top: number;
  readonly rows: number;
  readonly frame: number | null;
  /** The open trace's overlap, in ms of the Profile. */
  readonly mark: MsRange | null;
  readonly checkout: string | null;
  /** The frame height (FRAMES by density); defaults to Balanced's. */
  readonly rowHeight?: number;
}

const fitted = (text: string, room: number, charWidth: number) => {
  const fits = Math.floor(room / charWidth);

  if (fits >= text.length) return text;

  return fits < 2 ? "" : `${text.slice(0, fits - 1)}…`;
};

const labelOf = (scene: Scene, node: number, selected: boolean) => {
  const fn = scene.detail.hotFunctions[scene.layout.functionOf[node] ?? -1];

  if (fn === undefined) return "(unknown)";

  return selected ? `${fn.name} · ${placeLabel(fn, scene.checkout)}` : fn.name;
};

const drawMark = (
  context: CanvasRenderingContext2D,
  scene: Scene,
  width: number,
  colour: string
) => {
  if (scene.mark === null) return;
  const { from, to } = scene.window;
  const scale = width / Math.max(to - from, 1e-9);
  const left = Math.max(0, (scene.mark.from - from) * scale);
  const right = Math.min(width, (scene.mark.to - from) * scale);

  if (right <= left) return;
  context.fillStyle = colour;
  context.fillRect(left, 1, Math.max(2, right - left), 2);
};

/** Paints `scene` on `canvas` at its CSS size; returns how many frames it drew. */
export const drawFlame = (canvas: HTMLCanvasElement, palette: Palette, scene: Scene): number => {
  const ratio = window.devicePixelRatio || 1;
  const { width, height } = canvas.getBoundingClientRect();
  const context = canvas.getContext("2d");

  if (context === null || width === 0) return 0;

  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }

  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const row = scene.rowHeight ?? FRAME;
  const level = row + FRAME_GAP;

  context.font = `${row < FRAMES.balanced ? 10 : 11}px ${palette.family}`;
  context.textBaseline = "middle";
  const charWidth = context.measureText("M").width || 7;
  const view = { window: scene.window, width, top: scene.top, rows: scene.rows };
  const origins = originsOf(scene.detail.hotFunctions, scene.checkout);

  drawMark(context, scene, width, palette.mark);

  return eachVisibleFrame(scene.layout, view, (node, x, w, depth) => {
    const y = MARK_STRIP + (depth - scene.top) * level;
    const selected = node === scene.frame;
    const fn = scene.layout.functionOf[node] ?? 0;

    const shades = palette.fills[origins[fn] ?? "runtime"];

    context.fillStyle = selected ? palette.selected : (shades[fn % shades.length] ?? "");
    context.fillRect(x, y, Math.max(1, w - (w > 3 ? 1 : 0)), row);

    if (w < LABEL_PAD * 2 + charWidth * 2) return;
    const text = fitted(labelOf(scene, node, selected), w - LABEL_PAD * 2, charWidth);

    context.fillStyle = selected ? palette.selectedLabel : palette.label;
    context.fillText(text, x + LABEL_PAD, y + row / 2 + 0.5);
  });
};
