import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { DrawerBody, drawerOf, filterIn, kickerOf } from "./QueryLogDrawer.tsx";

const SESSIONS = new Map([["s-overdue", "Fix overdue totals"]]);

test("a filter reads as itself exactly when it is every session, you, or a session with rows here", () => {
  forEveryCombination(
    { filter: ["all", "you", "s-overdue", "s-elsewhere"], here: [new Map(), SESSIONS] },
    ({ filter, here }) => {
      const applied = filterIn(filter, here);

      expect(applied === filter).toBe(filter === "all" || filter === "you" || here.has(filter));

      if (applied !== filter) expect(applied).toBe("all");
    }
  );
});

const EVERY = {
  open: [false, true],
  log: ["loading", "ready", "failed"],
  error: ["the log is gone"],
  shown: [0, 3],
} as const;

test("rows show exactly when the drawer is open, the log is read and something passes the filter", () => {
  forEveryCombination(EVERY, (input) => {
    const body = drawerOf(input);

    expect(DrawerBody.$is("Rows")(body)).toBe(
      input.open && input.log === "ready" && input.shown > 0
    );
    expect(DrawerBody.$is("Collapsed")(body)).toBe(!input.open);

    if (input.open && input.log === "failed")
      expect(body).toEqual(DrawerBody.Failed({ error: input.error }));
  });
});

test("the header counts rows only once the log is read", () => {
  forEveryCombination(
    {
      scope: [null, { source: "app" }, { source: "app", table: "invoices" }],
      log: EVERY.log,
      shown: EVERY.shown,
    },
    ({ scope, log, shown }) => {
      const counted = /· \d+$/.test(kickerOf(scope, log, shown));

      expect(counted).toBe(log === "ready");
    }
  );
});
