import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { progressShown, railMarks, TabBody, tabBodyOf } from "./tabBody.ts";

test("the tab's body: 'No tasks yet' only while nothing is mapped and it is still going (02-6)", () => {
  forEveryCombination(
    {
      tasks: [0, 3, 120],
      proposals: [0, 2],
      state: ["running", "paused", "completed", "archived"],
      filtering: [false, true],
      rows: [0, 5],
    },
    (input) => {
      const body = tabBodyOf(input);
      const done = input.state === "completed" || input.state === "archived";

      expect(TabBody.$is("NoTasks")(body)).toBe(
        input.tasks === 0 && input.proposals === 0 && !done
      );
      // The completion card shows for every finished Constellation, empty or not.
      expect(TabBody.$is("Rail")(body) && body.card).toBe(done);
      expect(TabBody.$is("Rail")(body) && body.nothingMatches).toBe(
        !TabBody.$is("NoTasks")(body) && input.filtering && input.rows === 0
      );
      expect(progressShown(body)).toBe(input.tasks > 0);
    }
  );
});

test("one row is current: the selection, else the focus; a different focus keeps its own fill (02-6)", () => {
  forEveryCombination(
    { selected: [null, "task:B1", "task:B2"], focused: [null, "task:B1", "task:B2"] },
    ({ selected, focused }) => {
      const marks = railMarks(selected, focused);

      expect(marks.current).toBe(selected ?? focused);
      expect(marks.focused !== null && marks.focused === marks.current).toBe(false);
      expect(marks.focused).toBe(focused !== null && focused !== marks.current ? focused : null);
    }
  );
});

const rail = (card: boolean, nothingMatches: boolean, progress: boolean) =>
  TabBody.Rail({ card, nothingMatches, progress });

test.each<[string, Parameters<typeof tabBodyOf>[0], TabBody]>([
  [
    "running, nothing mapped",
    { tasks: 0, proposals: 0, state: "running", filtering: false, rows: 0 },
    TabBody.NoTasks(),
  ],
  [
    "paused, nothing mapped",
    { tasks: 0, proposals: 0, state: "paused", filtering: true, rows: 0 },
    TabBody.NoTasks(),
  ],
  [
    "running, only proposals",
    { tasks: 0, proposals: 2, state: "running", filtering: false, rows: 2 },
    rail(false, false, false),
  ],
  [
    "completed, nothing mapped",
    { tasks: 0, proposals: 0, state: "completed", filtering: false, rows: 0 },
    rail(true, false, false),
  ],
  [
    "archived with Tasks",
    { tasks: 3, proposals: 0, state: "archived", filtering: false, rows: 3 },
    rail(true, false, true),
  ],
  [
    "running, a filter hiding every row",
    { tasks: 3, proposals: 0, state: "running", filtering: true, rows: 0 },
    rail(false, true, true),
  ],
  [
    "running, a filter showing rows",
    { tasks: 3, proposals: 0, state: "running", filtering: true, rows: 2 },
    rail(false, false, true),
  ],
  [
    "running, no filter, all folded",
    { tasks: 3, proposals: 0, state: "running", filtering: false, rows: 0 },
    rail(false, false, true),
  ],
])("%s (02-6)", (_, input, body) => {
  expect(tabBodyOf(input)).toEqual(body);
});

test.each([
  [null, null, { current: null, focused: null }],
  [null, "task:B1", { current: "task:B1", focused: null }],
  ["task:A1", null, { current: "task:A1", focused: null }],
  ["task:B1", "task:B1", { current: "task:B1", focused: null }],
  ["task:A1", "task:B1", { current: "task:A1", focused: "task:B1" }],
] as const)("selected %p, focused %p: the marks (02-6)", (selected, focused, marks) => {
  expect(railMarks(selected, focused)).toEqual(marks);
});
