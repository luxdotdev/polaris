import { expect, test } from "bun:test";
import { createJumper, JUMP_TRIES, type ScrollList, type Timers } from "./jump.ts";
import { outputView, type OutputRow } from "./model.ts";
import { paperConstellation } from "./paper.testing.ts";

const NOW = Date.parse("2026-12-15T14:00:00Z");

const source = paperConstellation(NOW);

const lead = { role: "lead", sessionId: "lead", taskId: null } as const;

const GROUPS = outputView(source, lead, null, NOW).rows.flatMap((r) =>
  r.kind === "group" ? [r.name] : []
);

/** Every group folded, or every group open. */
const rowsWith = (folded: boolean) =>
  outputView(source, lead, null, NOW, new Map(GROUPS.map((g) => [g, !folded]))).rows;

/** The last Task row with every group open: the farthest jump. */
const FAR = (() => {
  const last = rowsWith(false).findLast((r) => r.kind === "task");

  if (last?.kind !== "task") throw new Error("no task rows");

  return last.id;
})();

const indexOfFar = (rows: ReadonlyArray<OutputRow>) =>
  rows.findIndex((r) => r.kind === "task" && r.id === FAR);

/** A list over `shown.current` that throws past its end, as VirtualizedList's scrollToIndex does. */
const throwingList = (shown: { readonly current: ReadonlyArray<OutputRow> }) => {
  const scrolled: Array<number> = [];

  const list: ScrollList = {
    scrollToIndex: ({ index }) => {
      const count = shown.current.length;

      if (index < 0 || index >= count)
        throw new Error(`scrollToIndex out of range: ${index} of ${count}`);
      scrolled.push(index);
    },
    scrollToOffset: () => undefined,
  };

  return { list: { current: list }, scrolled };
};

/** Timers the test fires by hand. */
const manualTimers = () => {
  const due = new Set<() => void>();

  const timers: Timers<() => void> = {
    set: (run) => {
      due.add(run);

      return run;
    },
    clear: (timer) => due.delete(timer),
  };

  const fire = () => {
    const now = [...due];

    due.clear();

    for (const run of now) run();
  };

  return { timers, fire, pending: () => due.size };
};

test("a retry after its group folds re-resolves the Task, so it never scrolls past the end", () => {
  const shown = { current: rowsWith(false) };
  const { list, scrolled } = throwingList(shown);
  const clock = manualTimers();
  const jumper = createJumper(list, shown, clock.timers);
  const at = indexOfFar(shown.current);

  jumper.jump(FAR);

  expect(scrolled).toEqual([at]);

  // The list couldn't place the row yet; before the retry runs, every group folds.
  jumper.failed({ averageItemLength: 44, index: at });
  shown.current = rowsWith(true);

  expect(at).toBeGreaterThanOrEqual(shown.current.length);

  jumper.rowsChanged();

  expect(() => clock.fire()).not.toThrow();
  expect(scrolled).toEqual([at]);
});

test("a row the list keeps failing to place is retried a bounded number of times", () => {
  const shown = { current: rowsWith(false) };
  const { list, scrolled } = throwingList(shown);
  const clock = manualTimers();
  const jumper = createJumper(list, shown, clock.timers);
  const at = indexOfFar(shown.current);

  jumper.jump(FAR);

  for (let n = 0; n < JUMP_TRIES + 3; n += 1) {
    jumper.failed({ averageItemLength: 44, index: at });
    clock.fire();
  }

  expect(scrolled).toHaveLength(1 + JUMP_TRIES);
  expect(clock.pending()).toBe(0);
});

test("a jump into a fold lands once the reveal has unfolded the row", () => {
  const shown = { current: rowsWith(true) };
  const { list, scrolled } = throwingList(shown);
  const jumper = createJumper(list, shown, manualTimers().timers);

  jumper.jump(FAR);

  expect(scrolled).toEqual([]);

  shown.current = rowsWith(false);
  jumper.rowsChanged();

  expect(scrolled).toEqual([indexOfFar(shown.current)]);
});
