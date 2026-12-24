/** A Schedule's Approval may be answered from its text, so the text says all it does (V-547). */
import { expect, test } from "bun:test";
import {
  SchedulePlacement,
  ScheduleRule,
  ScheduleTarget,
  SessionId,
  WorkspaceId,
} from "@polaris/protocol";
import { emptyModel } from "../store/model.ts";
import { scheduleDescription } from "./description.ts";

const daily = {
  workspaceId: WorkspaceId.make("polaris"),
  message: "Check the tides",
  rule: ScheduleRule.cases.Cron.make({ expression: "0 2 * * *" }),
  zone: "America/New_York",
  target: ScheduleTarget.cases.NewSession.make({
    start: {
      harness: "codex",
      model: null,
      effort: null,
      permissionMode: "supervised",
      placement: SchedulePlacement.cases.InPlace.make({}),
    },
  }),
};

const said = (change: Partial<Parameters<typeof scheduleDescription>[1]>) =>
  scheduleDescription(emptyModel, { ...daily, ...change }).split("\n");

const PLAIN = [
  "0 2 * * * (America/New_York) in polaris",
  "Starts codex · supervised",
  "Model: Harness default",
  "Check the tides",
];

test("a schedule with every default says when, where, what and its message", () => {
  expect(said({ endsAt: null, graceSeconds: 3600 })).toEqual(PLAIN);
});

test("an end, a grace, a worktree and an effort are each named", () => {
  const target = ScheduleTarget.cases.NewSession.make({
    start: {
      ...daily.target.start,
      effort: "high",
      daybreak: true,
      placement: SchedulePlacement.cases.NewWorktree.make({ baseRef: "main" }),
    },
  });

  expect(said({ endsAt: "2027-01-01T00:00:00.000Z", graceSeconds: 60, target })).toEqual([
    PLAIN[0]!,
    "Until 2027-01-01T00:00:00.000Z",
    "Runs only if at most 60 seconds late",
    PLAIN[1]!,
    "In a new worktree from main",
    "Model: Harness default · Daybreak",
    "Effort: high",
    "Check the tides",
  ]);
});

test("a one-off is late without limit by default, and says a shorter one", () => {
  const rule = ScheduleRule.cases.Once.make({ at: "2027-01-01T00:00:00.000Z" });

  expect(said({ rule, graceSeconds: null })[1]).toBe(PLAIN[1]);
  expect(said({ rule, graceSeconds: 0 })[1]).toBe("Runs only if at most 0 seconds late");
  expect(said({ graceSeconds: null })[1]).toBe("Runs however late it is");
});

test("a line break in a branch can't pass for another line", () => {
  const target = ScheduleTarget.cases.NewSession.make({
    start: {
      ...daily.target.start,
      placement: SchedulePlacement.cases.NewWorktree.make({ baseRef: "main\nModel: gpt-6-sol" }),
    },
  });

  expect(said({ target })[2]).toBe("In a new worktree from main\uFFFDModel: gpt-6-sol");
});

test("a turn into another session names it", () => {
  const target = ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make("tides") });

  expect(scheduleDescription(emptyModel, { ...daily, target }, SessionId.make("me"))).toContain(
    "Sends a Turn to tides"
  );
});
