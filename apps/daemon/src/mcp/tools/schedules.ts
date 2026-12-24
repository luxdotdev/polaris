/**
 * `schedules` and `schedule` (ENG-1512, ADR 0145): an agent's Schedules over the `Schedules`
 * service. Workspace, start options and time zone come from the calling session and Host.
 */
import {
  type AgentSession,
  CommandId,
  type ConstellationRejected,
  type NotFound,
  type NotGranted,
  type Schedule,
  ScheduleId,
  type ScheduleLimit,
  SchedulePlacement,
  type ScheduleRule,
  type ScheduleShortId,
  type ScheduleStartOptions,
  ScheduleTarget,
  type ScheduleTimeInvalid,
  ScheduleTimeZone,
  type ScheduleTooOften,
  ScheduleUnknown,
  type SessionId,
  type TaskId,
  type Unsupported,
  type WorkspaceId,
} from "@polaris/protocol";
import { Context, Effect, Match, Predicate, Schema, type Types } from "effect";
import { FOREIGN_CHAIN_REFUSAL } from "../../schedules/authority.ts";
import type { ScheduleChange, Schedules } from "../../schedules/service.ts";
import type { EventStore } from "../../store/EventStore.ts";
import type { Actor } from "../../transport/actor.ts";
import { CallCommandId, oncePerCall } from "./idempotency.ts";
import { sessionTool, text } from "./session.ts";
import { cancelled, detail, listing, paused, ran, type Reader, saved } from "./schedulesFormat.ts";
import {
  type ChangeInput,
  type CreateInput,
  isOnce,
  ListInput,
  ruleOf,
  scheduleAlternatives,
  ScheduleInput,
  zoneOf,
} from "./schedulesInput.ts";
import {
  flatJsonSchema,
  READ_ONLY,
  errorResult,
  rejection,
  withRequestId,
  type BoundTool,
  type McpToolResult,
  type ToolCaller,
} from "./shared.ts";

/** The calling session as a Schedule needs it: its Workspace and its start options. */
export interface ScheduleCaller {
  readonly workspaceId: WorkspaceId;
  readonly start: ScheduleStartOptions;
}

export interface ScheduleContext {
  /** Null when the session isn't on this Host. */
  readonly caller: ScheduleCaller | null;
  readonly workspaceNames: ReadonlyMap<WorkspaceId, string>;
  /** The review Tasks whose paired Sweeps the caller works in; it schedules nothing until they settle. */
  readonly pairedIn: ReadonlyArray<TaskId>;
}

export interface ScheduleSessionTools {
  readonly schedules: Schedules["Service"];
  readonly context: (caller: SessionId) => Effect.Effect<ScheduleContext>;
  /** The Host's zone, an agent's default (ENG-1512). */
  readonly zone: ScheduleTimeZone;
  readonly now: () => Date;
}

const isZone = Schema.is(ScheduleTimeZone);

const hostZone = () => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return isZone(zone) ? zone : "UTC";
};

export interface HostTime {
  readonly zone: () => ScheduleTimeZone;
  readonly now: () => Date;
}

/** The Host's clock and zone for the tools; tests provide a fixed one. */
export class ScheduleHostTime extends Context.Reference<HostTime>("polaris/mcp/ScheduleHostTime", {
  defaultValue: () => ({ zone: hostZone, now: () => new Date() }),
}) {}

/** A worktree session's firings work in that worktree; any other's in the Workspace directory. */
const startOf = (session: AgentSession): ScheduleStartOptions => {
  const start = {
    harness: session.harness,
    model: session.model,
    effort: session.effort ?? null,
    permissionMode: session.permissionMode,
    placement:
      session.worktreeId === null
        ? SchedulePlacement.cases.InPlace.make({})
        : SchedulePlacement.cases.ExistingWorktree.make({ path: session.cwd }),
  };

  return session.daybreak ? { ...start, daybreak: true } : start;
};

/** The Daemon's adapter: the caller and the Host's Workspaces as the store holds them now. */
export const sessionScheduleTools = (
  store: EventStore["Service"],
  schedules: Schedules["Service"],
  time: HostTime
): ScheduleSessionTools => ({
  schedules,
  zone: time.zone(),
  now: time.now,
  context: (caller) =>
    Effect.gen(function* () {
      const model = yield* store.model;

      // Imported late as session_control does: the sweeps module reaches back into the MCP.
      const { pairingVisibility } = yield* Effect.promise(
        () => import("../../constellation/sweeps/visibility.ts")
      );

      const record = model.sessions.get(caller);

      return {
        caller:
          record === undefined
            ? null
            : { workspaceId: record.session.workspaceId, start: startOf(record.session) },
        workspaceNames: new Map(
          [...model.workspaces.values()].map((workspace) => [workspace.id, workspace.name])
        ),
        pairedIn: pairingVisibility(model, caller).sides.map((side) => side.review),
      };
    }),
});

const LIST_DESCRIPTION =
  'List the Schedules this session and the sessions that started it made: short id (s3), when (rule in its time zone), what it starts, next firing or paused/done, last firing, and the message. Pass id for one in full with its whole message, state ("active", "paused", "done") to filter, and after: "s12" for the page after s12. Text is capped near 16,000 characters.';

const ACT_DESCRIPTION =
  "Make or change a Schedule: a message the Host sends later, once or repeating, even after this Turn ends and with no app open. Use this rather than your Harness's own scheduling or wake-up tools (such as CronCreate, ScheduleWakeup or a sleep loop), which end with the session. Create with {message, at} to fire once (ISO time or relative \"in 2h\") or {message, cron} to repeat (5 fields, at least 5 minutes apart); times read in timezone, default the Host's. Workspace, Harness, Model and permission mode come from this session. Creating may raise an Approval for the user to let this session make Schedules; while one the user paused stands, cancelling it, creating another, or changing another's message, time or target always does. Agents hold at most 10 active or paused by default. Another session's Schedules you may only pause or cancel. Act on one by short id: {change: \"s3\", ...}, {pause}, {resume}, {cancel}, {run} (fire now).";

type Refusal =
  | ConstellationRejected
  | ScheduleTimeInvalid
  | ScheduleTooOften
  | ScheduleLimit
  | ScheduleUnknown
  | NotFound
  | NotGranted
  | Unsupported;

const TIME_FIX = {
  at: 'Pass at as a real date and time ("2026-12-13T12:00", read in timezone unless it ends in Z or an offset) or relative ("in 2h", "in 45m", "in 1d"), later than now. Near a clock change, pick a time the zone has once, or add its offset ("2027-03-14T03:30-04:00").',
  cron: 'Pass cron as five fields: minute hour day-of-month month weekday, e.g. "0 12 * * 0" for Sundays at 12:00 or "*/30 9-17 * * 1-5" for every half hour of the working day.',
  timezone:
    'Pass an IANA zone such as "America/New_York" or "Europe/Berlin", or leave timezone out for the Host\'s.',
  end: "Pass an end time later than the first firing, or leave it out.",
  grace: "Leave the grace period out to use the default.",
} as const;

/** Each refusal as a coded finding whose fix is the next call to make. */
const refusal = (error: Refusal) =>
  Match.value(error).pipe(
    Match.tag("ConstellationRejected", (rejected) => rejected),
    Match.tag("NotGranted", (refused) =>
      rejection(
        "E-NOT-GRANTED",
        refused.reason ??
          "This session may not make or change Schedules: the user didn't allow the make-Schedules Grant",
        refused.reason === undefined
          ? "Ask the user to allow this session to make Schedules, then call again with the same requestId; or ask them to make it in the Desktop App."
          : refused.reason === FOREIGN_CHAIN_REFUSAL
            ? 'Pause or cancel it (schedule {pause: "s3"} or {cancel: "s3"}), or ask the session that made it, or the user, to change it.'
            : "Ask the user to make or change this Schedule in the Desktop App."
      )
    ),
    Match.tag("ScheduleTimeInvalid", ({ field, message }) =>
      rejection("E-SCHEDULE-TIME", message, TIME_FIX[field])
    ),
    Match.tag("ScheduleTooOften", (tooOften) =>
      rejection(
        "E-SCHEDULE-TOO-OFTEN",
        tooOften.message,
        `Use a rule at least ${tooOften.minimumMinutes} minutes apart, e.g. "*/${tooOften.minimumMinutes} * * * *"; for a single follow-up pass at instead.`
      )
    ),
    Match.tag("ScheduleLimit", (limited) =>
      rejection(
        "E-SCHEDULE-LIMIT",
        limited.message,
        'Cancel one you no longer need (schedules lists them; schedule {cancel: "s3"}), or ask the user to raise schedules.agentLimit.'
      )
    ),
    Match.tag("ScheduleUnknown", ({ id }) =>
      rejection(
        "E-SCHEDULE-UNKNOWN",
        `There is no Schedule ${id} that this session can see.`,
        "Call schedules for the short ids you can act on."
      )
    ),
    Match.tag("NotFound", ({ what, id }) =>
      rejection("E-NOT-FOUND", `No ${what} "${id}"`, "Call schedules to see what exists.")
    ),
    Match.tag("Unsupported", () =>
      rejection(
        "E-UNAVAILABLE",
        "Schedules aren't available on this Host yet",
        "Continue without a Schedule and tell the user when the timing matters."
      )
    ),
    Match.exhaustive
  );

const notHere = rejection(
  "E-SESSION",
  "This session isn't on this Host",
  "Ask the user to make the Schedule in the Desktop App."
);

export const alone = (reviews: ReadonlyArray<TaskId>) =>
  rejection(
    "E-SWEEP-INDEPENDENT",
    `This session is a pair of ${reviews.join(", ")}'s paired Sweeps and works alone until they settle: it can't schedule work`,
    "Finish the Sweep in this Turn; nothing scheduled may carry it past the review."
  );

/** `after` named a Schedule that isn't in the list (cancelled since the last page). */
const pageGone = (after: string) =>
  Effect.fail(
    rejection(
      "E-SCHEDULE-UNKNOWN",
      `There is no Schedule ${after} in this list to page after.`,
      "Call schedules without after to start from the first page."
    )
  );

const nothingToChange = rejection(
  "E-INPUT",
  "Invalid input for schedule: change names no field to change.",
  'Add message, at, cron, timezone or target beside change, e.g. {change: "s3", cron: "0 9 * * 1-5"}.'
);

const noTime = rejection(
  "E-SCHEDULE-TIME",
  "A new Schedule needs a time: neither at nor cron was given.",
  'Pass at for once ("in 2h", "2026-12-13T12:00") or cron to repeat ("0 9 * * 1-5").'
);

interface Call {
  readonly tools: ScheduleSessionTools;
  readonly by: Actor;
  readonly sessionId: SessionId;
  readonly caller: ScheduleCaller;
  readonly reader: Reader;
}

const targetOf = (call: Call, rule: ScheduleRule, chosen: "own" | "new" | undefined) =>
  (chosen ?? (isOnce(rule) ? "own" : "new")) === "own"
    ? ScheduleTarget.cases.OwnSession.make({ sessionId: call.sessionId })
    : ScheduleTarget.cases.NewSession.make({ start: call.caller.start });

/** The call's id, stable for a retry under the same requestId; the Schedules service replays it. */
const commandOf = Effect.map(CallCommandId, (id) => id ?? CommandId.make(crypto.randomUUID()));

const create = (call: Call, input: typeof CreateInput.Type) =>
  Effect.gen(function* () {
    const zone = yield* zoneOf(input.timezone, call.tools.zone);
    const rule = yield* ruleOf(input, zone, call.reader.now);

    if (rule === undefined) return yield* noTime;
    const id = yield* commandOf;

    const schedule = yield* call.tools.schedules.create(
      {
        // The call's id: a retry with the same requestId names the Schedule it already made.
        scheduleId: ScheduleId.make(`sched_${id}`),
        workspaceId: call.caller.workspaceId,
        message: input.message,
        rule,
        zone,
        target: targetOf(call, rule, input.target),
      },
      call.by,
      id
    );

    return saved("Scheduled", schedule, call.reader);
  });

const find = (call: Call, ref: ScheduleShortId) =>
  Effect.flatMap(call.tools.schedules.list({}, call.by), ({ schedules }) => {
    const found = schedules.find((schedule) => schedule.shortId === ref);

    return found === undefined
      ? Effect.fail(new ScheduleUnknown({ id: ref }))
      : Effect.succeed(found);
  });

const change = (call: Call, input: typeof ChangeInput.Type) =>
  Effect.gen(function* () {
    const { change: ref, message, target, ...time } = input;

    if (Object.keys(input).length === 1) return yield* nothingToChange;
    const before = yield* find(call, ref);
    const zone = yield* zoneOf(time.timezone, before.zone);
    const rule = yield* ruleOf(time, zone, call.reader.now);

    const edit: Types.Mutable<ScheduleChange> = {};

    if (message !== undefined) edit.message = message;

    if (rule !== undefined) edit.rule = rule;

    if (time.timezone !== undefined) edit.zone = zone;

    if (target !== undefined) edit.target = targetOf(call, rule ?? before.rule, target);
    const after = yield* call.tools.schedules.change(ref, edit, call.by, yield* commandOf);

    return saved("Changed", after, call.reader);
  });

const said = (answer: string): McpToolResult => text([answer]);

/** A failed manual firing is an error with its fix, yet a result: the call keeps its receipt. */
const runAnswer = (schedule: Schedule, reader: Reader): McpToolResult => {
  const answer = ran(schedule, reader);

  return Predicate.isString(answer)
    ? said(answer)
    : errorResult(rejection(answer.code, answer.message, answer.fix));
};

const act = (call: Call, input: ScheduleInput): Effect.Effect<McpToolResult, Refusal> =>
  Match.value(input).pipe(
    Match.when({ pause: Match.string }, ({ pause }) =>
      Effect.map(
        Effect.flatMap(commandOf, (id) => call.tools.schedules.pause(pause, call.by, id)),
        (schedule: Schedule) => said(paused(schedule))
      )
    ),
    Match.when({ resume: Match.string }, ({ resume }) =>
      Effect.map(
        Effect.flatMap(commandOf, (id) => call.tools.schedules.resume(resume, call.by, id)),
        (schedule: Schedule) => said(saved("Resumed", schedule, call.reader))
      )
    ),
    Match.when({ cancel: Match.string }, ({ cancel }) =>
      Effect.as(
        Effect.flatMap(commandOf, (id) => call.tools.schedules.cancel(cancel, call.by, id)),
        said(cancelled(cancel))
      )
    ),
    Match.when({ run: Match.string }, ({ run }) =>
      Effect.map(
        Effect.flatMap(commandOf, (id) => call.tools.schedules.runNow(run, call.by, id)),
        (schedule: Schedule) => runAnswer(schedule, call.reader)
      )
    ),
    Match.when({ change: Match.string }, (changed) => Effect.map(change(call, changed), said)),
    Match.orElse((created) => Effect.map(create(call, created), said))
  );

/** The caller as it stands at the call; refuses a session off this Host or in a paired Sweep. */
const callFor = (tools: ScheduleSessionTools, sessionId: SessionId) =>
  Effect.gen(function* () {
    const context = yield* tools.context(sessionId);

    if (context.pairedIn.length > 0) return yield* alone(context.pairedIn);

    if (context.caller === null) return yield* notHere;

    return {
      tools,
      sessionId,
      by: { kind: "agentSession", sessionId } satisfies Actor,
      caller: context.caller,
      reader: { sessionId, workspaceNames: context.workspaceNames, now: tools.now() },
    };
  });

export const SCHEDULE_TOOL_NAMES = ["schedules", "schedule"] as const;

export const scheduleTools = (
  caller: ToolCaller,
  tools: ScheduleSessionTools
): ReadonlyArray<BoundTool> => {
  const list = sessionTool(
    "schedules",
    LIST_DESCRIPTION,
    ListInput,
    ({ id, state, after }) =>
      Effect.gen(function* () {
        const call = yield* callFor(tools, caller.sessionId);

        if (id !== undefined) return text([detail(yield* find(call, id), call.reader)]);
        const { schedules } = yield* tools.schedules.list({}, call.by);
        const page = listing(schedules, call.reader, { state, after });

        return page === null ? yield* pageGone(after ?? "") : text([page]);
      }).pipe(Effect.mapError(refusal)),
    { annotations: READ_ONLY }
  );

  const schedule = sessionTool(
    "schedule",
    ACT_DESCRIPTION,
    ScheduleInput,
    (input) =>
      // A retry under the same call id gets the first answer, so run and cancel act once.
      oncePerCall(
        Effect.flatMap(callFor(tools, caller.sessionId), (call) => act(call, input)).pipe(
          Effect.mapError(refusal)
        ),
        () => true
      ),
    { mutates: caller }
  );

  // Harness APIs refuse a top-level anyOf: the alternatives are advertised as one flat object.
  return [list, { ...schedule, inputSchema: withRequestId(flatJsonSchema(scheduleAlternatives)) }];
};

/** Why a paired Sweep's session has no Schedule tools, for a call that names one; null otherwise. */
export const scheduleToolsWithheld = (tools: ScheduleSessionTools, sessionId: SessionId) =>
  Effect.runPromise(
    Effect.map(tools.context(sessionId), (context) =>
      context.pairedIn.length > 0 ? alone(context.pairedIn) : null
    )
  );
