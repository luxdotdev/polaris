/** WCAG 2 contrast between opaque `#rrggbb` colours, for keeping text readable on computed fills. */

const linear = (channel: number) => {
  const value = channel / 255;

  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) =>
    linear(Number.parseInt(hex.slice(at, at + 2), 16))
  );

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The contrast ratio of two opaque colours, 1 to 21. */
export const contrast = (a: string, b: string): number => {
  const [high = 0, low = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);

  return (high + 0.05) / (low + 0.05);
};

/** WCAG 1.4.3's minimum for body text (12pt code included). */
export const TEXT_CONTRAST = 4.5;

/** WCAG 1.4.3's minimum for large text, and 1.4.11's for a meaningful symbol. */
export const LARGE_CONTRAST = 3;

const channel = (hex: string, at: number) => Number.parseInt(hex.slice(at, at + 2), 16);

/** `fg` (its own alpha too) at `opacity` over opaque `bg`, as the compositor blends it. */
export const composite = (fg: string, bg: string, opacity = 1): string => {
  const alpha = opacity * (fg.length === 9 ? channel(fg, 7) / 255 : 1);

  const blend = (at: number) =>
    Math.round(alpha * channel(fg, at) + (1 - alpha) * channel(bg, at))
      .toString(16)
      .padStart(2, "0");

  return `#${[1, 3, 5].map(blend).join("")}`;
};
