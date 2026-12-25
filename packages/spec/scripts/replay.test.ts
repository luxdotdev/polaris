/** What the Engine's trace replay leaves out of a log because the spec has no such step. */
import { expect, test } from "bun:test";
import { toUnits } from "./replay.ts";

type Log = Parameters<typeof toUnits>[0]["log"];

const event = (tag: string, what: string, over: Partial<Log[number]> = {}) => ({
  commandId: null,
  session: "s1",
  tag,
  what,
  ...over,
});

const asked = event("ApprovalRequested", "ApprovalRequested(q)", {
  requestId: "q",
  turnId: "t1",
});

const waiting = event("SessionStateChanged", "StateChanged(needs-you)", { state: "needs-you" });

const kindsOf = (...events: ReadonlyArray<Omit<Log[number], "seq">>) =>
  toUnits({
    log: events.map((e, index) => ({ ...e, seq: index + 1 })),
    commands: {},
    restarts: [],
  }).units.map((unit) => unit.events.map(({ kind }) => kind));

test("a question recorded again for the user replays as the one request (ENG-1806)", () => {
  const once = kindsOf(asked, waiting);

  expect(once).toHaveLength(1);
  expect(kindsOf(asked, waiting, asked)).toEqual(once);
});

test("a different request is still its own step", () => {
  const second = { ...asked, requestId: "r", what: "ApprovalRequested(r)" };

  expect(kindsOf(asked, waiting, second)).toHaveLength(2);
});
