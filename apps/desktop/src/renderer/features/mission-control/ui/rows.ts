/** The list's rows in key order: each item, and under a Lead its needs-you workers (ENG-586). */
import type { MissionItem, NeedsYouWorker, Section, SectionId } from "../model/types.ts";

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

const rowsOf = (item: MissionItem, section: SectionId | null): ReadonlyArray<Row> => {
  const own: Row = { id: item.id, domId: domIdOf(item.id), item, section };

  if (item.kind !== "lead") return [own];

  return [
    own,
    ...item.needsYou.map((worker): Row => {
      const id = `${item.id}\u0000${worker.taskId}`;

      return { id, domId: domIdOf(id), item, worker, section };
    }),
  ];
};

export const sectionRows = (sections: ReadonlyArray<Section>): ReadonlyArray<Row> =>
  sections.flatMap((section) => section.items.flatMap((item) => rowsOf(item, section.id)));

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
