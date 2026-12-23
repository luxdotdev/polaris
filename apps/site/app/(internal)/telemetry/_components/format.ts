/** Number formatting for the dashboards; a missing value reads as an em dash. */
const DASH = "—";

export const fmtInt = (value: number): string => Math.round(value).toLocaleString("en-US");

export const fmtCompact = (value: number): string =>
  new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);

export const fmtMs = (value: number | null): string => {
  if (value === null) return DASH;

  if (value >= 10_000) return `${(value / 1000).toFixed(0)} s`;

  if (value >= 1000) return `${(value / 1000).toFixed(1)} s`;

  return `${value.toFixed(value < 10 ? 1 : 0)} ms`;
};

export const fmtUnit = (value: number | null, unit: string): string => {
  if (value === null) return DASH;

  if (unit === "ms") return fmtMs(value);

  return `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
};

export const fmtShare = (share: number): string => `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;

/** How long ago, in its largest whole unit; the exact time belongs beside it. */
export const fmtAge = (ms: number): string => {
  const minutes = Math.floor(ms / 60_000);

  if (minutes < 1) return "Just now";

  if (minutes < 60) return `${minutes}m ago`;

  return minutes < 1440 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 1440)}d ago`;
};

export const fmtDelta = (pct: number | null): string => {
  if (pct === null) return DASH;

  return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
};
