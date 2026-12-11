/** Synthetic Schedules for the preview scenes and tests (no real people, Workspaces or machines). */
import {
  Schedule,
  ScheduleAuthority,
  ScheduleId,
  SchedulePlacement,
  ScheduleRule,
  ScheduleShortId,
  ScheduleTarget,
  Starter,
  WorkspaceId,
} from "@polaris/protocol";

export const FIXTURE_ZONE = "America/New_York";

export const fixtureSchedule = (
  n: number,
  fields: Partial<ConstructorParameters<typeof Schedule>[0]> = {}
) =>
  new Schedule({
    id: ScheduleId.make(`sch-fixture-${n}`),
    shortId: ScheduleShortId.make(`s${n}`),
    workspaceId: WorkspaceId.make("webapp"),
    message: `Fixture message ${n}`,
    rule: ScheduleRule.cases.Cron.make({ expression: "0 9 * * 1-5" }),
    zone: FIXTURE_ZONE,
    graceSeconds: 3600,
    endsAt: null,
    target: ScheduleTarget.cases.NewSession.make({
      start: {
        harness: "claude",
        model: null,
        effort: null,
        permissionMode: "auto",
        placement: SchedulePlacement.cases.InPlace.make({}),
      },
    }),
    creator: Starter.cases.User.make({}),
    chain: [],
    authority: ScheduleAuthority.cases.User.make({}),
    state: "active",
    pauseReason: null,
    nextFiringAt: "2026-12-14T14:00:00.000Z",
    lastFiring: null,
    consecutiveFailures: 0,
    createdAt: "2026-12-01T12:00:00.000Z",
    ...fields,
  });
