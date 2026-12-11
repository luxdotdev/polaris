import { expect, test } from "bun:test";
import {
  Schedule,
  ScheduleAuthority,
  ScheduleFiringOutcome,
  ScheduleId,
  ScheduleRule,
  ScheduleShortId,
  ScheduleTarget,
  SessionId,
  Starter,
  WorkspaceId,
} from "@polaris/protocol";
import { ran } from "./schedulesFormat.ts";

const ranAfter = (outcome: ScheduleFiringOutcome) =>
  ran(
    new Schedule({
      id: ScheduleId.make("schedule-1"),
      shortId: ScheduleShortId.make("s1"),
      workspaceId: WorkspaceId.make("w"),
      message: "Check the nightly build",
      rule: ScheduleRule.cases.Cron.make({ expression: "0 9 * * *" }),
      zone: "UTC",
      graceSeconds: 3600,
      endsAt: null,
      target: ScheduleTarget.cases.OwnSession.make({ sessionId: SessionId.make("me") }),
      creator: Starter.cases.AgentSession.make({ sessionId: SessionId.make("me") }),
      chain: [SessionId.make("me")],
      authority: ScheduleAuthority.cases.User.make({}),
      state: "active",
      pauseReason: null,
      nextFiringAt: "2026-12-11T09:00:00.000Z",
      lastFiring: {
        scheduledFor: "2026-12-10T15:00:00.000Z",
        at: "2026-12-10T15:00:01.000Z",
        manual: true,
        missed: 0,
        outcome,
      },
      consecutiveFailures: 0,
      createdAt: "2026-12-10T09:00:00.000Z",
    }),
    { sessionId: SessionId.make("me"), workspaceNames: new Map(), now: new Date() }
  );

test("a run the Host restarted while sending fails, and says to check the session first", () => {
  expect(
    ranAfter(ScheduleFiringOutcome.cases.Failed.make({ reason: "interrupted", detail: "" }))
  ).toEqual({
    code: "E-SCHEDULE-RUN",
    message:
      "Ran s1 now, but the host restarted while sending it, so whether the agent got it is unknown.",
    fix: 'Check the session before running again: the agent may have the message. If it doesn\'t, call schedule {run: "s1"} again with a new requestId.',
  });
});
