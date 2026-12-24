/**
 * Scheduled Turns (ENG-1512): a session an agent scheduled two Turns into, whose last prompt a
 * Schedule sent (`#preview/scheduled`), and an agent asking for the `schedule` Grant
 * (`#preview/schedule-grant`). Times are computed from now, so rules and "next …" agree.
 */
import {
  Actor,
  ApprovalRequest,
  RequestId,
  ScheduleId,
  ScheduleRule,
  ScheduleTarget,
  SessionId,
  TurnItem,
} from "@polaris/protocol";
import { schedulesFromSnapshot } from "../../../store/hostSchedules.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import type { AppState } from "../../../store/store.ts";
import { fixtureSchedule } from "../../schedule/preview/fixtures.ts";
import { cronNext, localZone } from "../../schedule/model/when.ts";
import { model, session, turn, view, workspaceId } from "./fixtures.ts";

const I = TurnItem.cases;

const HOUR = 3_600_000;

const SCHEDULED = SessionId.make("s-scheduled");

/** The top of the hour `hours` from now. */
const onTheHour = (hours: number) => new Date(Math.floor(Date.now() / HOUR) * HOUR + hours * HOUR);

/** The session's two Schedules: a one-off later today and every weekday at 9:00. */
export const scheduledSchedules = () => {
  const zone = localZone();
  const later = onTheHour(2).toISOString();
  const into = ScheduleTarget.cases.OwnSession.make({ sessionId: SCHEDULED });

  return [
    fixtureSchedule(11, {
      workspaceId,
      message: "Check the deploy finished and post the summary in the release thread",
      rule: ScheduleRule.cases.Once.make({ at: later }),
      zone,
      target: into,
      nextFiringAt: later,
    }),
    fixtureSchedule(12, {
      workspaceId,
      message: "Summarize overnight CI failures",
      zone,
      target: into,
      nextFiringAt: cronNext("0 9 * * 1-5", zone, new Date())?.toISOString() ?? null,
    }),
  ];
};

export const scheduled = (): SessionModel => {
  const s = session("s-scheduled", { title: "Watch the release deploy", state: "idle" });
  const due = onTheHour(-1);

  const first = turn(
    s.id,
    1,
    "Start the release deploy and check on it after lunch.",
    "completed",
    [],
    {
      startedAt: new Date(due.getTime() - 3 * HOUR).toISOString(),
      endedAt: new Date(due.getTime() - 3 * HOUR + 90_000).toISOString(),
    }
  );

  const fired = turn(
    s.id,
    2,
    "Check the deploy is halfway and that error rates are flat",
    "completed",
    [],
    {
      actor: Actor.cases.Schedule.make({
        scheduleId: ScheduleId.make("sch-fixture-10"),
        scheduledFor: due.toISOString(),
      }),
      startedAt: new Date(due.getTime() + 2000).toISOString(),
      endedAt: new Date(due.getTime() + 64_000).toISOString(),
    }
  );

  return model({
    session: s,
    turns: [
      view(first, [
        I.AssistantMessage.make({
          id: "m1",
          text: "The deploy is rolling out to the first region. I scheduled a check-in for later today and a weekday summary of overnight CI.",
        }),
      ]),
      view(fired, [
        I.AssistantMessage.make({
          id: "m2",
          text: "Halfway: 3 of 6 regions are on the new build and error rates are flat at 0.02%.",
        }),
      ]),
    ],
  });
};

export const scheduleGrant = (): SessionModel => {
  const s = session("s-schedule-grant", {
    title: "Nightly dependency updates",
    state: "needs-you",
  });

  const t = turn(s.id, 1, "Check for dependency updates every night at 2:00", "working");

  return model({
    session: s,
    turns: [
      view(t, [
        I.AssistantMessage.make({
          id: "m1",
          text: "I'll make a schedule that runs this every night at 2:00 in this workspace.",
        }),
      ]),
    ],
    pendingApprovals: [
      new ApprovalRequest({
        id: RequestId.make("r-schedule"),
        sessionId: s.id,
        turnId: t.id,
        kind: "grant",
        title: "Allow this session to make or change a schedule?",
        detail: "Make a schedule: every day at 2:00, “Check for dependency updates”",
        textExact: true,
        options: [],
        openedAt: new Date(Date.now() - 40_000).toISOString(),
        grant: {
          kind: "schedule",
          action: "dispatch:CreateSchedule",
          targetSessionId: null,
          rememberable: true,
        },
      }),
    ],
  });
};

/** The scheduled scene's Schedules in the Host model, for its notice strip. */
export const withSchedules = (state: AppState, hostKey: string): AppState => {
  const hostModel = state.hostModels[hostKey];

  return hostModel === undefined
    ? state
    : {
        ...state,
        hostModels: {
          ...state.hostModels,
          [hostKey]: { ...hostModel, schedules: schedulesFromSnapshot(scheduledSchedules()) },
        },
      };
};
