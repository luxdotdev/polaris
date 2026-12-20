import { expect, test } from "bun:test";
import { fullAccount } from "./fake.testing.ts";
import { Event, Step, initial, reduce, stepOf, type State } from "./state.ts";

const run = (events: ReadonlyArray<Event>, from: State = initial) => events.reduce(reduce, from);

const tagOf = (state: State, key: string) => stepOf(state, key)._tag;

test("asking on one row closes another row's confirm, but not a row that is running", () => {
  const state = run([
    Event.Ask({ key: "a" }),
    Event.Start({ key: "a" }),
    Event.Ask({ key: "b" }),
    Event.Ask({ key: "c" }),
  ]);

  expect([tagOf(state, "a"), tagOf(state, "b"), tagOf(state, "c")]).toEqual([
    "Working",
    "Idle",
    "Confirming",
  ]);
});

test("a running row takes no second start, ask or cancel", () => {
  const working = run([Event.Ask({ key: "a" }), Event.Start({ key: "a" })]);

  for (const event of [
    Event.Start({ key: "a" }),
    Event.Ask({ key: "a" }),
    Event.Cancel({ key: "a" }),
  ])
    expect(tagOf(reduce(working, event), "a")).toBe("Working");
});

test("a finished action leaves its notice until the next one starts", () => {
  const done = run([
    Event.Ask({ key: "a" }),
    Event.Start({ key: "a" }),
    Event.Done({ key: "a", notice: "Revoked." }),
  ]);

  expect(done.notice).toBe("Revoked.");
  expect(tagOf(done, "a")).toBe("Idle");
  expect(run([Event.Ask({ key: "b" })], done).notice).toBeNull();
});

test("a refusal keeps the row open to try again", () => {
  const refused = run([
    Event.Ask({ key: "a" }),
    Event.Start({ key: "a" }),
    Event.Refused({ key: "a", reason: "No." }),
  ]);

  expect(stepOf(refused, "a")).toEqual(Step.Refused({ reason: "No." }));
  expect(tagOf(reduce(refused, Event.Start({ key: "a" })), "a")).toBe("Working");
});

test("signing out drops every row step and notice, and a later read doesn't bring the account back", () => {
  const out = run([
    Event.Loaded({ account: fullAccount(new Date()) }),
    Event.Ask({ key: "a" }),
    Event.Start({ key: "a" }),
    Event.SignedOut(),
    Event.Loaded({ account: fullAccount(new Date()) }),
  ]);

  expect(out.load._tag).toBe("SignedOut");
  expect(out.steps.size).toBe(0);
});
