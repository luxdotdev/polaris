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
