/** How /stats writes numbers: shares to one decimal, under 0.1% as "<0.1%" (ENG-1390). */

/** A share (0–1) as a percent with one decimal; a nonzero share under 0.1% reads "<0.1%". */
export const percent = (share: number): string => {
  const value = share * 100;

  if (value > 0 && value < 0.1) return "<0.1%";

  return `${value.toFixed(1)}%`;
};

const UNITS: ReadonlyArray<readonly [number, string]> = [
  [1e12, "T"],
  [1e9, "B"],
  [1e6, "M"],
  [1e3, "K"],
];

/** 48.2B, 9.4M, 412K; below 10,000 as a grouped integer. */
export const compact = (value: number): string => {
  if (Math.abs(value) < 10_000) return Math.round(value).toLocaleString("en-US");
  const [size, unit] = UNITS.find(([threshold]) => Math.abs(value) >= threshold) ?? [1, ""];

  return `${(value / size).toFixed(1).replace(/\.0$/, "")}${unit}`;
};

/** A count written in full: 21,480. */
export const whole = (value: number): string => Math.round(value).toLocaleString("en-US");

/** USD at a glance: $1.21M, $312K, $58. */
export const usd = (value: number): string => {
  if (value >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;

  if (value >= 1e3) return `$${Math.round(value / 1e3)}K`;

  return `$${Math.round(value)}`;
};

/** Milliseconds as seconds with one decimal: "1.4 s". */
export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A UTC day as "Dec 8"; with `year`, "Dec 8, 2026". */
export const dayLabel = (day: string, year = false): string => {
  const [y, m, d] = day.split("-").map(Number);
  const label = `${MONTHS[(m ?? 1) - 1]} ${d}`;

  return year ? `${label}, ${y}` : label;
};
