/**
 * How large a Workspace's Vulnerabilities are as a feed's snapshot sends them (ENG-1087): bytes of
 * UTF-8 JSON, counted without building the JSON, each record's size kept until it changes, and
 * counting stops once past the budget. A frame carries 16 MiB; the list stays under half that.
 */
import {
  DismissalProposal,
  LabelAgreement,
  DomainEvent,
  EvidenceAttachment,
  Sweep,
  type SweepCoverage,
  VULNERABILITY_ITEM_BUDGET_BYTES,
  VULNERABILITY_LIMITS,
  Vulnerability,
  VulnerabilityBooks,
  VulnerabilityFix,
  type VulnerabilityId,
  VulnerabilityLink,
  VulnerabilityPlacement,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import {
  foldVulnerabilityEvent,
  isVulnerabilityEvent,
  listed,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";

/** Per-field caps on Sweep start and finish, keeping each Sweep well below the 8 MiB book cap. */
export const SWEEP_LIMITS = {
  scope: VULNERABILITY_LIMITS.line,
  coverageEntries: VULNERABILITY_LIMITS.coverage,
  coverageEntry: VULNERABILITY_LIMITS.line,
  coverageChars: VULNERABILITY_LIMITS.text,
  noLongerFinds: VULNERABILITY_LIMITS.coverage,
} as const;

const tooLarge = (message: string, fix: string) =>
  new VulnerabilityRefused({ code: "E-TOO-LARGE", message, fix });

/** Refuse a `sweep_start` scope past its character cap. */
export const scopeCapError = (scope: string): VulnerabilityRefused | null =>
  scope.length > SWEEP_LIMITS.scope
    ? tooLarge(
        `Sweep scope is ${scope.length} characters; the limit is ${SWEEP_LIMITS.scope}`,
        `Shorten scope to at most ${SWEEP_LIMITS.scope} characters and call sweep_start again.`
      )
    : null;

const coverageCapError = (
  field: "clean" | "notChecked",
  entries: ReadonlyArray<string>
): VulnerabilityRefused | null => {
  if (entries.length > SWEEP_LIMITS.coverageEntries)
    return tooLarge(
      `Sweep ${field} coverage has ${entries.length} entries; the limit is ${SWEEP_LIMITS.coverageEntries}`,
      `The Sweep is still running. Group paths into fewer entries in ${field} (at most ${SWEEP_LIMITS.coverageEntries}) and call sweep_finish again.`
    );

  let total = 0;

  for (const entry of entries) {
    if (entry.length > SWEEP_LIMITS.coverageEntry)
      return tooLarge(
        `A Sweep ${field} coverage entry is ${entry.length} characters; the limit is ${SWEEP_LIMITS.coverageEntry}`,
        `The Sweep is still running. Shorten entries in ${field} to at most ${SWEEP_LIMITS.coverageEntry} characters and call sweep_finish again.`
      );

    total += entry.length;
  }

  return total > SWEEP_LIMITS.coverageChars
    ? tooLarge(
        `Sweep ${field} coverage totals ${total} characters; the limit is ${SWEEP_LIMITS.coverageChars}`,
        `The Sweep is still running. Shorten ${field} to at most ${SWEEP_LIMITS.coverageChars} characters (group paths by directory or area) and call sweep_finish again.`
      )
    : null;
};

/** Refuse a `sweep_finish` whose coverage or `noLongerFinds` passes its per-field caps. */
export const finishCapError = (
  coverage: SweepCoverage,
  noLongerFinds: ReadonlyArray<VulnerabilityId>
): VulnerabilityRefused | null =>
  coverageCapError("clean", coverage.clean) ??
  coverageCapError("notChecked", coverage.notChecked) ??
  (noLongerFinds.length > SWEEP_LIMITS.noLongerFinds
    ? tooLarge(
        `noLongerFinds has ${noLongerFinds.length} entries; the limit is ${SWEEP_LIMITS.noLongerFinds}`,
        `The Sweep is still running. Pass at most ${SWEEP_LIMITS.noLongerFinds} ids in noLongerFinds and call sweep_finish again.`
      )
    : null);

/** The most a Workspace's list or feed item may take, as UTF-8 JSON. */
export const LIST_BUDGET_BYTES = VULNERABILITY_ITEM_BUDGET_BYTES;

const MiB = 1024 * 1024;

/** `"\n"` and its kin take two bytes; the other control characters `\u00XX`, six. */
const SHORT_ESCAPES = new Set([0x08, 0x09, 0x0a, 0x0c, 0x0d, 0x22, 0x5c]);

/** `text`'s bytes as JSON.stringify writes it, quotes included; counting stops once past `cap`. */
const stringBytes = (text: string, cap: number) => {
  let bytes = 2;

  for (let i = 0; i < text.length && bytes <= cap; i += 1) {
    const unit = text.charCodeAt(i);
    const next = text.charCodeAt(i + 1);

    if (SHORT_ESCAPES.has(unit)) bytes += 2;
    else if (unit < 0x20) bytes += 6;
    else if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      bytes += 4;
      i += 1;
    }
    // A lone surrogate is written `\uXXXX`.
    else if (unit >= 0xd800 && unit <= 0xdfff) bytes += 6;
    else bytes += 3;
  }

  return bytes;
};

/** `value`'s bytes as JSON; counting stops once past `cap`. */
const jsonBytes = (value: Schema.Json, cap: number): number => {
  if (value === null) return 4;

  if (Predicate.isString(value)) return stringBytes(value, cap);

  if (Predicate.isNumber(value) || Predicate.isBoolean(value)) return JSON.stringify(value).length;

  const entries: ReadonlyArray<readonly [string | null, Schema.Json]> = Array.isArray(value)
    ? value.map((item) => [null, item] as const)
    : Object.entries(value);

  let bytes = 2;

  for (const [n, [key, item]] of entries.entries()) {
    if (bytes > cap) break;
    const lead = (n > 0 ? 1 : 0) + (key === null ? 0 : stringBytes(key, cap) + 1);
    bytes += lead + jsonBytes(item, cap - bytes - lead);
  }

  return bytes;
};

const encodeVulnerability = Schema.encodeSync(Vulnerability);

const encodeSweep = Schema.encodeSync(Sweep);

const encodePlacement = Schema.encodeSync(VulnerabilityPlacement);

const encodeBooks = Schema.encodeSync(VulnerabilityBooks);

/** Each record's and Sweep's size, kept while it is unchanged (a change is a new value). */
const sizes = new WeakMap<Vulnerability | Sweep, number>();

const placementSizes = new WeakMap<VulnerabilityPlacement, number>();

const itemBytes = (item: Vulnerability | Sweep, cap: number) => {
  const known = sizes.get(item);

  if (known !== undefined) return known;
  const encoded = item instanceof Vulnerability ? encodeVulnerability(item) : encodeSweep(item);

  const bytes = jsonBytes(encoded, cap);

  if (bytes <= cap) sizes.set(item, bytes);

  return bytes;
};

/** Encoded UTF-8 JSON bytes of one Vulnerability or Sweep, cached while unchanged. */
export const measureItemBytes = (
  item: Vulnerability | Sweep,
  cap: number = LIST_BUDGET_BYTES
): number => itemBytes(item, cap);

const VulnerabilityPart = Schema.Union([
  VulnerabilityFix,
  DismissalProposal,
  EvidenceAttachment,
  VulnerabilityLink,
  LabelAgreement,
]);

/** A part one session adds to a record: a fix, proposal, attachment, link or label agreement. */
export type VulnerabilityPart = typeof VulnerabilityPart.Type;

const encodePart = Schema.encodeSync(VulnerabilityPart);

const partSizes = new WeakMap<VulnerabilityPart, number>();

/** Encoded UTF-8 JSON bytes of one part of a record, cached by object identity. */
export const measurePartBytes = (part: VulnerabilityPart): number => {
  const known = partSizes.get(part);

  if (known !== undefined) return known;
  const bytes = jsonBytes(encodePart(part), LIST_BUDGET_BYTES);
  partSizes.set(part, bytes);

  return bytes;
};

/** Encoded UTF-8 JSON bytes of one VulnerabilityPlacement, cached by object identity. */
export const measurePlacementBytes = (
  placement: VulnerabilityPlacement,
  cap: number = LIST_BUDGET_BYTES
): number => {
  const known = placementSizes.get(placement);

  if (known !== undefined) return known;
  const bytes = jsonBytes(encodePlacement(placement), cap);

  if (bytes <= cap) placementSizes.set(placement, bytes);

  return bytes;
};

/** Encoded UTF-8 JSON bytes of a VulnerabilityBooks listing. */
export const measureBooksBytes = (
  books: VulnerabilityBooks,
  cap: number = LIST_BUDGET_BYTES
): number => jsonBytes(encodeBooks(books), cap);

/** `{"vulnerabilities":[],"sweeps":[]}` around the items. */
const FRAME = JSON.stringify({ vulnerabilities: [], sweeps: [] }).length;

export interface ListSize {
  /** Counted so far: the whole list's bytes when `within`, else just past the budget. */
  readonly bytes: number;
  readonly within: boolean;
  /** Items counted before it stopped. */
  readonly counted: number;
}

/** The book's list size against `budget`, stopping at the first item that passes it. */
export const measureList = (
  book: VulnerabilityBook,
  budget: number = LIST_BUDGET_BYTES
): ListSize => {
  let bytes = FRAME;
  let counted = 0;

  for (const items of [listed(book), [...book.sweeps.values()]])
    for (const [n, item] of items.entries()) {
      const comma = n > 0 ? 1 : 0;
      bytes += comma + itemBytes(item, budget - bytes - comma);
      counted += 1;

      if (bytes > budget) return { bytes, within: false, counted };
    }

  return { bytes, within: true, counted };
};

/** The book after `events`, as the commit would fold them. */
export const bookAfter = (
  book: VulnerabilityBook,
  events: ReadonlyArray<DomainEvent>,
  at: string,
  includeViewOnly = false
) =>
  events.reduce(
    (folded, event) =>
      isVulnerabilityEvent(event)
        ? foldVulnerabilityEvent(folded, event, at, includeViewOnly)
        : folded,
    book
  );

const DEFAULT_LIMIT_FIX =
  "Nothing was recorded. Record or import fewer results with shorter texts, or merge duplicates first.";

/** Fix text for an over-budget `sweep_start`. */
export const START_OVER_BUDGET_FIX =
  "No Sweep was started. Shorten scope, or merge duplicate Vulnerabilities to free room in this checkout's book before starting another Sweep.";

/** Fix text for an over-budget `sweep_finish`; a bare finish still ends the Sweep. */
export const FINISH_OVER_BUDGET_FIX =
  "The Sweep is still running. Shorten clean, notChecked or noLongerFinds and call sweep_finish again, or pass empty clean and notChecked with no noLongerFinds to end the Sweep in a full book.";

const limitRefusal = (code: string, counted?: number, fix: string = DEFAULT_LIMIT_FIX) => {
  const detail = counted === undefined ? "" : ` (counted past ${(counted / MiB).toFixed(1)} MiB)`;

  return new VulnerabilityRefused({
    code,
    message: `This would make the Workspace's Vulnerabilities more than ${LIST_BUDGET_BYTES / MiB} MiB as Clients receive them${detail}; they stay under ${LIST_BUDGET_BYTES / MiB} MiB`,
    fix,
  });
};

/** Check the visible budget first; a paired refusal never identifies which book exceeded it (ADR 0129). */
export const writeBudget = (
  stored: () => VulnerabilityBook,
  code: string,
  visible?: () => VulnerabilityBook,
  fix?: string
): VulnerabilityRefused | null => {
  if (visible !== undefined && !measureList(visible()).within)
    return limitRefusal(code, undefined, fix);
  const size = measureList(stored());

  return size.within
    ? null
    : limitRefusal(code, visible === undefined ? size.bytes : undefined, fix);
};

/** The refusal of `events` when either list after them would pass the budget. */
export const overBudget = (
  book: VulnerabilityBook,
  events: ReadonlyArray<DomainEvent>,
  at: string,
  code: string,
  visible?: VulnerabilityBook,
  fix?: string
) =>
  writeBudget(
    () => bookAfter(book, events, at),
    code,
    visible === undefined ? undefined : () => bookAfter(visible, events, at, true),
    fix
  );

/** `overBudget` for a pair: the refusal never says how far the list went (ADR 0129). */
export const overBudgetUncounted = (
  book: VulnerabilityBook,
  events: ReadonlyArray<DomainEvent>,
  at: string,
  code: string,
  fix?: string
) =>
  overBudget(book, events, at, code, undefined, fix) === null
    ? null
    : limitRefusal(code, undefined, fix);
