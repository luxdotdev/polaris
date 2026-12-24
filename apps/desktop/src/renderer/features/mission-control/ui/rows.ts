/** The list's rows in key order: each item, and under a Lead its needs-you workers (ENG-586). */
import { stableMerge, stableMergeSections } from "../model/sections.ts";
import {
  type MissionItem,
  type NeedsYouWorker,
  type Section,
  SECTION_LABELS,
  type SectionId,
} from "../model/types.ts";
import type { InsideGroup } from "./prompt/inside.ts";

export interface Row {
  /** The focus id: the item's, or the Lead's with the worker's Task. */
  readonly id: string;
  /** For `aria-activedescendant`. */
  readonly domId: string;
  readonly item: MissionItem;
  /** A nested worker row opens the worker's session. */
  readonly worker?: NeedsYouWorker;
  readonly section: SectionId | null;
}

let next = 0;

const domIds = new Map<string, string>();

/** Item ids hold NULs and Host keys; the DOM gets a short stable id instead. */
const domIdOf = (id: string) => {
  let dom = domIds.get(id);

  if (dom === undefined) {
    next += 1;
    dom = `mc-row-${next}`;
    domIds.set(id, dom);
  }

  return dom;
};

const workerRowId = (item: MissionItem, worker: NeedsYouWorker) =>
  `${item.id}\u0000${worker.taskId}`;

const rowsOf = (item: MissionItem, section: SectionId | null): ReadonlyArray<Row> => {
  const own: Row = { id: item.id, domId: domIdOf(item.id), item, section };

  if (item.kind !== "lead") return [own];

  return [
    own,
    ...item.needsYou.map((worker): Row => {
      const id = workerRowId(item, worker);

      return { id, domId: domIdOf(id), item, worker, section };
    }),
  ];
};

/** The item a focus id belongs to: a nested worker row's is its Lead (item ids hold NULs too). */
export const focusedItemId = (
  items: ReadonlyArray<MissionItem>,
  focusedId: string | null
): string | null => {
  const owner = items.find(
    (item) =>
      item.kind === "lead" &&
      item.needsYou.some((worker) => workerRowId(item, worker) === focusedId)
  );

  return owner?.id ?? focusedId;
};

/** Stable rows pin the focused row's item, so a focused worker keeps its Lead in place. */
export const mergeShownSections = (
  shown: ReadonlyArray<Section>,
  next: ReadonlyArray<Section>,
  focusedId: string | null
): ReadonlyArray<Section> =>
  stableMergeSections(
    shown,
    next,
    focusedItemId(
      shown.flatMap((s) => s.items),
      focusedId
    )
  );

export const mergeShownResults = (
  shown: ReadonlyArray<MissionItem>,
  next: ReadonlyArray<MissionItem>,
  focusedId: string | null
): ReadonlyArray<MissionItem> => stableMerge(shown, next, focusedItemId(shown, focusedId));

export const sectionRows = (sections: ReadonlyArray<Section>): ReadonlyArray<Row> =>
  sections.flatMap((section) => section.items.flatMap((item) => rowsOf(item, section.id)));

/** Rows under a heading: a section of the empty query, or a group inside a session or Workspace. */
export interface ListGroup {
  readonly id: string;
  readonly label: string;
  /** Rows past the cap, for "· +N". */
  readonly overflow: number;
  readonly rows: ReadonlyArray<Row>;
}

export const sectionListGroups = (sections: ReadonlyArray<Section>): ReadonlyArray<ListGroup> =>
  sections.map((section) => ({
    id: section.id,
    label: SECTION_LABELS[section.id],
    overflow: section.overflow,
    rows: sectionRows([section]),
  }));

export const insideListGroups = (
  groups: ReadonlyArray<InsideGroup>,
  labels: Readonly<Record<InsideGroup["id"], string>>
): ReadonlyArray<ListGroup> =>
  groups.map(({ id, items, overflow }) => ({
    id,
    label: labels[id],
    overflow,
    rows: resultRows(items),
  }));

export const resultRows = (items: ReadonlyArray<MissionItem>): ReadonlyArray<Row> =>
  items.flatMap((item) => rowsOf(item, null));

/** ↑↓ move one row and stop at the ends. */
export const stepFocus = (
  rows: ReadonlyArray<Row>,
  focusedId: string | null,
  delta: 1 | -1
): string | null => {
  if (rows.length === 0) return null;
  const at = rows.findIndex((row) => row.id === focusedId);

  if (at === -1) return rows[0]?.id ?? null;

  return rows[Math.min(rows.length - 1, Math.max(0, at + delta))]?.id ?? null;
};
