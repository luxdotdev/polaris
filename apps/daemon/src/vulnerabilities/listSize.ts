/**
 * How large a Workspace's Vulnerabilities are as a feed's snapshot sends them (ENG-1087): bytes of
 * UTF-8 JSON, counted without building the JSON, each record's size kept until it changes, and
 * counting stops once past the budget. A frame carries 16 MiB; the list stays under half that.
 */
import {
  DomainEvent,
  Sweep,
  VULNERABILITY_ITEM_BUDGET_BYTES,
  Vulnerability,
  VulnerabilityBooks,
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
const after = (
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

const limitRefusal = (code: string, counted?: number) => {
  const detail = counted === undefined ? "" : ` (counted past ${(counted / MiB).toFixed(1)} MiB)`;

  return new VulnerabilityRefused({
    code,
    message: `This would make the Workspace's Vulnerabilities more than ${LIST_BUDGET_BYTES / MiB} MiB as Clients receive them${detail}; they stay under ${LIST_BUDGET_BYTES / MiB} MiB`,
    fix: "Nothing was recorded. Record or import fewer results with shorter texts, or merge duplicates first.",
  });
};

/** Check the visible budget first; a paired refusal never identifies which book exceeded it (ADR 0129). */
export const writeBudget = (
  stored: () => VulnerabilityBook,
  code: string,
  visible?: () => VulnerabilityBook
): VulnerabilityRefused | null => {
  if (visible !== undefined && !measureList(visible()).within) return limitRefusal(code);
  const size = measureList(stored());

  return size.within ? null : limitRefusal(code, visible === undefined ? size.bytes : undefined);
};

/** The refusal of `events` when either list after them would pass the budget. */
export const overBudget = (
  book: VulnerabilityBook,
  events: ReadonlyArray<DomainEvent>,
  at: string,
  code: string,
  visible?: VulnerabilityBook
) =>
  writeBudget(
    () => after(book, events, at),
    code,
    visible === undefined ? undefined : () => after(visible, events, at, true)
  );

/** `overBudget` for a pair: the refusal never says how far the list went (ADR 0129). */
export const overBudgetUncounted = (
  book: VulnerabilityBook,
  events: ReadonlyArray<DomainEvent>,
  at: string,
  code: string
) => (overBudget(book, events, at, code) === null ? null : limitRefusal(code));
