/**
 * 8 MiB snapshot parting and cursor paging for selected Vulnerability books (ADR 0146).
 */
import {
  recordNumber,
  type Sweep,
  type Vulnerability,
  type VulnerabilityBooks,
  VulnerabilityFeedItem,
  type VulnerabilityId,
  VulnerabilityList,
  type VulnerabilityPlacement,
  VulnerabilityRefused,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { listed } from "../store/vulnerabilities.ts";
import type { SelectedBooks } from "./books.ts";
import {
  LIST_BUDGET_BYTES,
  measureBooksBytes,
  measureItemBytes,
  measurePlacementBytes,
} from "./listSize.ts";

const encodeFeedItem = Schema.encodeSync(VulnerabilityFeedItem);

const encodeList = Schema.encodeSync(VulnerabilityList);

const SNAPSHOT_FRAME_BYTES = Buffer.byteLength(
  JSON.stringify(
    encodeFeedItem(
      VulnerabilityFeedItem.cases.Snapshot.make({
        list: new VulnerabilityList({ vulnerabilities: [], sweeps: [], placements: [] }),
        part: { index: 999999, remaining: 999999 },
      })
    )
  )
);

const LIST_FRAME_BYTES = Buffer.byteLength(
  JSON.stringify(
    encodeList(
      new VulnerabilityList({
        vulnerabilities: [],
        sweeps: [],
        placements: [],
        next: "s:99999999:v:99999999",
      })
    )
  )
);

const BOOKS_FIELD_OVERHEAD = Buffer.byteLength(',"books":');

const CURSOR_PATTERN = /^s:(\d+|done):v:(\d+)$/;

interface Cursor {
  readonly sweepAfter: number | "done";
  readonly vulnAfter: number;
}

const parseCursor = (cursor: string | undefined): Effect.Effect<Cursor, VulnerabilityRefused> => {
  if (cursor === undefined) return Effect.succeed({ sweepAfter: 0, vulnAfter: 0 });
  const match = CURSOR_PATTERN.exec(cursor);

  if (match === null)
    return Effect.fail(
      new VulnerabilityRefused({
        code: "E-CURSOR",
        message: `Invalid list cursor "${cursor}"`,
        fix: "Pass the `next` cursor returned by the previous vulnerabilities.list call, or omit cursor to start from the beginning.",
      })
    );

  return Effect.succeed({
    sweepAfter: match[1] === "done" ? "done" : Number(match[1]),
    vulnAfter: Number(match[2]),
  });
};

const placementById = (placements: ReadonlyArray<VulnerabilityPlacement>) =>
  new Map<VulnerabilityId, VulnerabilityPlacement>(
    placements.map((placement) => [placement.vulnerabilityId, placement])
  );

interface PackedEntry {
  readonly vulnerability: Vulnerability;
  readonly placement: VulnerabilityPlacement;
  readonly bytes: number;
}

interface PartBuffer {
  sweeps: Array<Sweep>;
  vulnerabilities: Array<Vulnerability>;
  placements: Array<VulnerabilityPlacement>;
  bytes: number;
  readonly hasExtraOverhead: boolean;
}

const emptyBuffer = (baseBytes: number, hasExtraOverhead: boolean): PartBuffer => ({
  sweeps: [],
  vulnerabilities: [],
  placements: [],
  bytes: baseBytes,
  hasExtraOverhead,
});

const canSplitBefore = (buffer: PartBuffer) =>
  buffer.sweeps.length > 0 || buffer.vulnerabilities.length > 0 || buffer.hasExtraOverhead;

const toList = (buffer: PartBuffer): VulnerabilityList =>
  new VulnerabilityList({
    vulnerabilities: buffer.vulnerabilities,
    sweeps: buffer.sweeps,
    placements: buffer.placements,
  });

const pairedEntries = (
  selected: SelectedBooks,
  budget: number,
  vulnAfter = 0
): ReadonlyArray<PackedEntry> => {
  const byId = placementById(selected.placements);

  return listed(selected.book)
    .toSorted((a, b) => recordNumber(a.id) - recordNumber(b.id))
    .flatMap((vulnerability) => {
      if (vulnAfter > 0 && recordNumber(vulnerability.id) <= vulnAfter) return [];
      const placement = byId.get(vulnerability.id);

      return placement === undefined
        ? []
        : [
            {
              vulnerability,
              placement,
              bytes:
                measureItemBytes(vulnerability, budget) + measurePlacementBytes(placement, budget),
            },
          ];
    });
};

const orderedSweeps = (
  selected: SelectedBooks,
  sweepAfter: number | "done"
): ReadonlyArray<Sweep> =>
  sweepAfter === "done"
    ? []
    : [...selected.book.sweeps.values()]
        .filter((sweep) => recordNumber(sweep.id) > sweepAfter)
        .toSorted((a, b) => recordNumber(a.id) - recordNumber(b.id));

const appendSweep = (
  parts: Array<VulnerabilityList>,
  current: PartBuffer,
  sweep: Sweep,
  budget: number
): PartBuffer => {
  const size = measureItemBytes(sweep, budget);
  const comma = current.sweeps.length > 0 ? 1 : 0;
  let target = current;

  if (target.bytes + comma + size > budget && canSplitBefore(target)) {
    parts.push(toList(target));
    target = emptyBuffer(SNAPSHOT_FRAME_BYTES, false);
  }

  target.sweeps.push(sweep);
  target.bytes += (target.sweeps.length > 1 ? 1 : 0) + size;

  return target;
};

const appendEntry = (
  parts: Array<VulnerabilityList>,
  current: PartBuffer,
  entry: PackedEntry,
  budget: number
): PartBuffer => {
  const commas = current.vulnerabilities.length > 0 ? 2 : 0;
  let target = current;

  if (target.bytes + commas + entry.bytes > budget && canSplitBefore(target)) {
    parts.push(toList(target));
    target = emptyBuffer(SNAPSHOT_FRAME_BYTES, false);
  }

  target.vulnerabilities.push(entry.vulnerability);
  target.placements.push(entry.placement);
  target.bytes += (target.vulnerabilities.length > 1 ? 2 : 0) + entry.bytes;

  return target;
};

/** A selection split into snapshot parts, each within `budget` UTF-8 JSON bytes (including `books` on part 0). */
export const snapshotParts = (
  selected: SelectedBooks,
  books?: VulnerabilityBooks,
  budget: number = LIST_BUDGET_BYTES
): Effect.Effect<ReadonlyArray<VulnerabilityList>, VulnerabilityRefused> => {
  const firstPartOverhead =
    books === undefined ? 0 : measureBooksBytes(books, budget) + BOOKS_FIELD_OVERHEAD;

  const parts: Array<VulnerabilityList> = [];
  let current = emptyBuffer(SNAPSHOT_FRAME_BYTES + firstPartOverhead, firstPartOverhead > 0);

  for (const sweep of orderedSweeps(selected, 0))
    current = appendSweep(parts, current, sweep, budget);

  for (const entry of pairedEntries(selected, budget))
    current = appendEntry(parts, current, entry, budget);

  parts.push(toList(current));

  return Effect.succeed(parts);
};

/** Parted `Snapshot` items for `watchSelected`: part 0 carries `books`, `remaining: 0` ends it. */
export const snapshotFeedItems = (
  selected: SelectedBooks,
  books: VulnerabilityBooks,
  budget: number = LIST_BUDGET_BYTES
): Effect.Effect<ReadonlyArray<VulnerabilityFeedItem>, VulnerabilityRefused> =>
  Effect.map(snapshotParts(selected, books, budget), (parts) =>
    parts.map((list, index) => {
      const part = { index, remaining: parts.length - 1 - index };

      return index === 0
        ? VulnerabilityFeedItem.cases.Snapshot.make({ list, part, books })
        : VulnerabilityFeedItem.cases.Snapshot.make({ list, part });
    })
  );

interface PageState {
  readonly sweeps: Array<Sweep>;
  readonly vulnerabilities: Array<Vulnerability>;
  readonly placements: Array<VulnerabilityPlacement>;
  bytes: number;
}

const packPageSweeps = (
  page: PageState,
  sweeps: ReadonlyArray<Sweep>,
  vulnAfter: number,
  budget: number
): string | null => {
  for (const sweep of sweeps) {
    const cost = (page.sweeps.length > 0 ? 1 : 0) + measureItemBytes(sweep, budget);

    if (page.bytes + cost > budget && page.sweeps.length > 0) {
      const last = page.sweeps[page.sweeps.length - 1];

      return last === undefined ? null : `s:${recordNumber(last.id)}:v:${vulnAfter}`;
    }

    page.sweeps.push(sweep);
    page.bytes += cost;
  }

  return null;
};

const packPageEntries = (
  page: PageState,
  entries: ReadonlyArray<PackedEntry>,
  vulnAfter: number,
  budget: number
): string | null => {
  for (const entry of entries) {
    const cost = (page.vulnerabilities.length > 0 ? 2 : 0) + entry.bytes;

    if (page.bytes + cost > budget && (page.sweeps.length > 0 || page.vulnerabilities.length > 0)) {
      const last = page.vulnerabilities[page.vulnerabilities.length - 1];

      return `s:done:v:${last === undefined ? vulnAfter : recordNumber(last.id)}`;
    }

    page.vulnerabilities.push(entry.vulnerability);
    page.placements.push(entry.placement);
    page.bytes += cost;
  }

  return null;
};

/** One page of `vulnerabilities.list` with `checkout`, staying within `budget` UTF-8 JSON bytes. */
export const pageList = Effect.fnUntraced(function* (
  selected: SelectedBooks,
  cursor?: string,
  budget: number = LIST_BUDGET_BYTES
) {
  const { sweepAfter, vulnAfter } = yield* parseCursor(cursor);

  const page: PageState = {
    sweeps: [],
    vulnerabilities: [],
    placements: [],
    bytes: LIST_FRAME_BYTES,
  };

  const sweepNext = packPageSweeps(page, orderedSweeps(selected, sweepAfter), vulnAfter, budget);

  if (sweepNext !== null)
    return new VulnerabilityList({
      vulnerabilities: page.vulnerabilities,
      sweeps: page.sweeps,
      placements: page.placements,
      next: sweepNext,
    });

  const vulnNext = packPageEntries(
    page,
    pairedEntries(selected, budget, vulnAfter),
    vulnAfter,
    budget
  );

  return new VulnerabilityList({
    vulnerabilities: page.vulnerabilities,
    sweeps: page.sweeps,
    placements: page.placements,
    next: vulnNext,
  });
});
