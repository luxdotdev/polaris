/**
 * The Harness cards under the composer (DESIGN.md, New session; Paper MR-4a/4b): the Desktop App's
 * `cardOptions` and card captions, and how the cards lay out in the column's width.
 */
import type { HarnessKind, HarnessStatus } from "@polaris/protocol";
import type { HarnessOption, LastUsed } from "./harness.ts";

/** At most three cards, as the Desktop App (its `MAX_HARNESS_CARDS`). */
export const MAX_HARNESS_CARDS = 3;

/** The most cards side by side; one more and they go two to a row (the Desktop App's `columns`). */
export const MAX_IN_ROW = 3;

/** The column is wide enough for the cards side by side (MR-4a); narrower, compact rows (MR-4b). */
export const GRID_MIN_WIDTH = 520;

const ready = (o: HarnessOption) => Number(o.status === "ready");

/** Ready ones first, then the most recently used, then the Host's order (the Desktop App's `byUse`). */
const byUse = (options: ReadonlyArray<HarnessOption>, lastUsed: LastUsed) =>
  [...options].sort(
    (a, b) =>
      ready(b) - ready(a) || (lastUsed.get(b.kind) ?? "").localeCompare(lastUsed.get(a.kind) ?? "")
  );

/**
 * The Harnesses that get a card: ready and most recently used first, up to three, always including
 * the chosen one (the Desktop App's `cardOptions`).
 */
export const cardOptions = (
  options: ReadonlyArray<HarnessOption>,
  lastUsed: LastUsed,
  chosen: HarnessKind | null
): ReadonlyArray<HarnessOption> => {
  const ordered = byUse(options, lastUsed);
  const shown = ordered.slice(0, MAX_HARNESS_CARDS);
  const picked = ordered.find((o) => o.kind === chosen);

  if (picked === undefined || shown.includes(picked)) return shown;

  return [...shown.slice(0, MAX_HARNESS_CARDS - 1), picked];
};

/** A Harness's status in words, as the Desktop App's `STATUS_LABELS`. */
export const STATUS_LABELS: Readonly<Record<HarnessStatus, string>> = {
  ready: "Ready",
  unknown: "Status unknown",
  "not-installed": "Not installed",
  unsupported: "Not supported",
  "needs-sign-in": "Needs sign-in",
  outdated: "Needs a newer version",
};

/** In place of a Model's name while the one a Harness starts on is still being listed. */
export const MODEL_PENDING = "Checking models…";

/**
 * A card's caption: when it can start, `model`, the chip's words for the Model it would start on (or
 * that it's still being listed); else its status.
 */
export const cardCaption = (option: Pick<HarnessOption, "status">, model: string): string =>
  option.status === "ready" || option.status === "unknown" ? model : STATUS_LABELS[option.status];

/** Side by side in a wide column (2), one compact row each otherwise (1). */
export const cardColumns = (width: number | null): 1 | 2 =>
  width !== null && width >= GRID_MIN_WIDTH ? 2 : 1;
