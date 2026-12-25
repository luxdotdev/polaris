/**
 * Who may make, see and change a Schedule, and what its firing may do (ADR 0145, ADR 0119).
 * The live `Schedules` layer calls these; nothing here commits or keeps state.
 */
import {
  type AgentSession,
  DEFAULT_SCHEDULE_AGENT_LIMIT,
  GRANT_KINDS,
  type GrantKind,
  NotFound,
  NotGranted,
  PermissionMode,
  type Schedule,
  ScheduleAuthority,
  SCHEDULE_AGENT_LIMIT_KEY,
  ScheduleAgentLimit,
  type ScheduleCreateInput,
  type ScheduleFailureReason,
  type ScheduleId,
  ScheduleLimit,
  SchedulePlacement,
  type ScheduleRule,
  type ScheduleTarget,
  ScheduleUnknown,
  type SessionId,
  Starter,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect, Option, Predicate, Schema } from "effect";
import { countsAsRunning, type SessionAction, starterChain } from "../engine/sessionGrantPolicy.ts";
import { oneLine } from "../engine/grantAction.ts";
import { hostSettings } from "../settings/index.ts";
import type { ReadModel } from "../store/model.ts";
import { type Actor, unattributedReason } from "../transport/actor.ts";
import type { ScheduleChange } from "./service.ts";
import { defaultGrace } from "./time.ts";

/** The fields a create settles for good: who made it and what its firings may do. */
export type ScheduleOwner = Pick<Schedule, "creator" | "chain" | "authority">;

export type ScheduleAction = "change" | "pause" | "resume" | "cancel" | "runNow";

/** Why a firing can't run: D1 records it as `ScheduleFailed` with this reason. */
export interface FireRefusal {
  readonly reason: Extract<ScheduleFailureReason, "revoked" | "limit">;
  readonly detail: string;
}

const USER_OWNER: ScheduleOwner = {
  creator: Starter.cases.User.make({}),
  chain: [],
  authority: ScheduleAuthority.cases.User.make({}),
};

const modeRank = (mode: PermissionMode) => PermissionMode.literals.indexOf(mode);

/** The Grant a session acts under now: its own remembered kinds and its Workspace's. */
export const heldGrant = (model: ReadModel, sessionId: SessionId): ReadonlySet<GrantKind> => {
  const session = model.sessions.get(sessionId)?.session;

  if (session === undefined) return new Set();

  return new Set([
    ...session.grant,
    ...(model.workspaces.get(session.workspaceId)?.sessionGrant ?? []),
  ]);
};

const workspaceHolds = (model: ReadModel, workspaceId: WorkspaceId, kind: GrantKind) =>
  model.workspaces.get(workspaceId)?.sessionGrant.includes(kind) === true;

const scheduleHeld = (model: ReadModel, session: AgentSession) => {
  if (session.grant.includes("schedule")) return "session" as const;

  return workspaceHolds(model, session.workspaceId, "schedule")
    ? ("workspace" as const)
    : ("once" as const);
};

/** A Polaris Subagent may not start sessions (ADR 0143), so neither may its Schedules. */
const SUBAGENT_SCHEDULE_REFUSAL =
  "A Polaris Subagent can't start sessions, so its Schedules can't either.";

const newSessionRefusal = (
  model: ReadModel,
  creator: AgentSession,
  start: Extract<ScheduleTarget, { _tag: "NewSession" }>["start"]
): string | null => {
  if (creator.subagent !== undefined) return SUBAGENT_SCHEDULE_REFUSAL;

  if (start.harness !== creator.harness)
    return `This session runs ${creator.harness}; its Schedules can start only ${creator.harness}.`;

  if (start.model !== creator.model)
    return `This session runs ${creator.model ?? "the Harness default model"}; its Schedules start sessions on the same model.`;

  if (start.daybreak === true && !creator.daybreak)
    return "This session runs without Daybreak; only the user can schedule a session with it.";

  if (modeRank(start.permissionMode) > modeRank(creator.permissionMode))
    return `This session runs in ${creator.permissionMode}; only the user can schedule a session in ${start.permissionMode}.`;

  return heldGrant(model, creator.id).has("start")
    ? null
    : "A Schedule that starts sessions needs this session to hold the start Grant always (for this session or Workspace).";
};

/** Why an agent's Schedule would reach past its creator: Workspace, target, Harness, Model, mode. */
export const scheduleTargetRefusal = (
  model: ReadModel,
  creator: AgentSession,
  workspaceId: WorkspaceId,
  target: ScheduleTarget
): string | null => {
  if (workspaceId !== creator.workspaceId)
    return "An agent makes and changes Schedules only in its own Workspace.";

  if (Predicate.isTagged(target, "OwnSession"))
    return target.sessionId === creator.id
      ? null
      : "An agent's Schedule sends Turns only to the agent's own session.";

  return newSessionRefusal(model, creator, target.start);
};

/**
 * `ScheduleLimit` when any session in `chain` already has `limit` active or paused agent
 * Schedules made by it or the sessions it started, `except` the one being resumed. Recheck
 * inside the commit: an Approval may wait in between.
 */
export const scheduleLimitRefusal = (
  schedules: Iterable<Schedule>,
  chain: ReadonlyArray<SessionId>,
  limit: number,
  except?: ScheduleId
): ScheduleLimit | null => {
  const held = [...schedules].filter(
    (s) => s.state !== "done" && s.id !== except && Predicate.isTagged(s.authority, "Agent")
  );

  return chain.some((id) => held.filter((s) => s.chain.includes(id)).length >= limit)
    ? new ScheduleLimit({ limit })
    : null;
};

const pausedByUser = (schedule: Schedule) =>
  schedule.state === "paused" && schedule.pauseReason === "user";

/** The action that may get around the user's pause: a cancel, or a change with its edit. */
export type Replacing =
  | { readonly cancelling: Schedule }
  | { readonly changing: Schedule; readonly edit: ScheduleChange };

const alters = <K extends "message" | "rule" | "zone" | "target">(
  schedule: Pick<Schedule, K>,
  edit: ScheduleChange,
  key: K
) => edit[key] !== undefined && JSON.stringify(edit[key]) !== JSON.stringify(schedule[key]);

/** The edit could make `schedule` do a paused one's work: another message, time or target, or a done one reopened. */
const couldReplace = (schedule: Schedule, edit: ScheduleChange) =>
  (["message", "rule", "zone", "target"] as const).some((key) => alters(schedule, edit, key)) ||
  (schedule.state === "done" &&
    (edit.rule !== undefined || edit.zone !== undefined || edit.endsAt !== undefined));

/**
 * The user-paused Schedules an agent's action would get around, so the user answers it each time
 * (V-508): the one it cancels, or, for a create or a change that could replace one, any other
 * that shares a session with its Starter chain.
 */
const userPausedFor = (
  model: ReadModel,
  schedules: Iterable<Schedule>,
  by: Actor,
  action?: Replacing
): ReadonlyArray<Schedule> => {
  if (by.kind !== "agentSession") return [];

  if (action !== undefined && "cancelling" in action)
    return pausedByUser(action.cancelling) ? [action.cancelling] : [];

  if (action !== undefined && !couldReplace(action.changing, action.edit)) return [];
  const chain = starterChain(model, by.sessionId);

  return [...schedules].filter(
    (s) => s.id !== action?.changing.id && pausedByUser(s) && s.chain.some((id) => chain.has(id))
  );
};

const replacing = (
  schedule: Schedule,
  action: ScheduleAction,
  edit: ScheduleChange = {}
): Replacing | null => {
  if (action === "cancel") return { cancelling: schedule };

  return action === "change" ? { changing: schedule, edit } : null;
};

/** Made by the caller, a session that started it, or a session it started. */
const madeInChainOf = (model: ReadModel, schedule: Schedule, caller: SessionId) => {
  const maker = schedule.chain[0];

  return (
    (maker !== undefined && starterChain(model, caller).has(maker)) ||
    schedule.chain.includes(caller)
  );
};

/** The user sees every Schedule; an agent its Starter chain's, or its Workspace's with the Grant there. */
export const scheduleVisible = (model: ReadModel, schedule: Schedule, by: Actor): boolean => {
  if (by.kind === "user") return true;

  if (by.kind !== "agentSession") return false;
  const session = model.sessions.get(by.sessionId)?.session;

  if (session === undefined) return false;

  if (madeInChainOf(model, schedule, session.id)) return true;

  return (
    schedule.workspaceId === session.workspaceId &&
    workspaceHolds(model, session.workspaceId, "schedule")
  );
};

const startsWithDaybreak = (target: ScheduleTarget) =>
  Predicate.isTagged(target, "NewSession") && target.start.daybreak === true;

/** A Schedule an agent sends may not fire with more than that agent holds now; pausing only narrows it. */
const exceedsRefusal = (
  model: ReadModel,
  schedule: Schedule,
  caller: AgentSession,
  action: ScheduleAction,
  target: ScheduleTarget
) => {
  const { authority } = schedule;

  if (!ScheduleAuthority.guards.Agent(authority))
    return "Only the user can change the user's own Schedules.";

  if (!SENDS.has(action)) return null;

  if (modeRank(authority.permissionMode) > modeRank(caller.permissionMode))
    return `This Schedule fires in ${authority.permissionMode}, above this session's ${caller.permissionMode}.`;

  if (startsWithDaybreak(target) && !caller.daybreak)
    return "This Schedule starts sessions with Daybreak, which this session runs without.";
  const held = heldGrant(model, caller.id);
  const missing = authority.grant.find((kind) => kind !== "schedule" && !held.has(kind));

  return missing === undefined
    ? null
    : `This Schedule fires with the ${missing} Grant, which this session doesn't hold.`;
};

type Described = Pick<Schedule, "workspaceId" | "message" | "rule" | "zone" | "target"> & {
  readonly endsAt?: Schedule["endsAt"] | undefined;
  readonly graceSeconds?: Schedule["graceSeconds"] | undefined;
};

const ruleText = (rule: ScheduleRule, zone: string) =>
  Predicate.isTagged(rule, "Once") ? `Once at ${rule.at}` : `${rule.expression} (${zone})`;

/** How late it may still run, where that isn't the rule's default. */
const graceText = ({ rule, graceSeconds }: Described) => {
  if (graceSeconds === undefined || graceSeconds === defaultGrace(rule)) return [];

  return [
    graceSeconds === null
      ? "Runs however late it is"
      : `Runs only if at most ${graceSeconds} seconds late`,
  ];
};

const placed = SchedulePlacement.match({
  InPlace: () => [],
  NewWorktree: ({ baseRef }) => [`In a new worktree${baseRef === null ? "" : ` from ${baseRef}`}`],
  ExistingWorktree: ({ path }) => [`In ${path}`],
});

const targetText = (model: ReadModel, target: ScheduleTarget, caller?: SessionId) => {
  if (Predicate.isTagged(target, "OwnSession"))
    return caller === undefined || target.sessionId === caller
      ? ["Sends a Turn to this session"]
      : [
          `Sends a Turn to ${model.sessions.get(target.sessionId)?.session.title || target.sessionId}`,
        ];
  const { start } = target;

  return [
    `Starts ${start.harness} · ${start.permissionMode}`,
    ...placed(start.placement),
    `Model: ${start.model ?? "Harness default"}${start.daybreak === true ? " · Daybreak" : ""}`,
    ...(start.effort === null ? [] : [`Effort: ${start.effort}`]),
  ];
};

/**
 * What the Grant Approval shows: when, in which Workspace, what it starts, and the whole
 * message, never cut: it fires later with no one watching.
 */
export const scheduleDescription = (model: ReadModel, fields: Described, caller?: SessionId) => {
  const workspace = model.workspaces.get(fields.workspaceId)?.name ?? fields.workspaceId;

  return [
    `${ruleText(fields.rule, fields.zone)} in ${workspace}`,
    ...(fields.endsAt == null ? [] : [`Until ${fields.endsAt}`]),
    ...graceText(fields),
    ...targetText(model, fields.target, caller),
  ]
    .map(oneLine)
    .concat(fields.message)
    .join("\n");
};

/** Leads the Approval of a create or change that asks because the user paused another Schedule. */
const pausedNote = (paused: ReadonlyArray<Schedule>, what: string) =>
  paused.length === 0
    ? ""
    : `You paused ${paused.map((s) => s.shortId).join(", ")}, made by this session or one it is linked to, so ${what} asks you first.\n`;

const refuse = (rpc: string, reason: string) => new NotGranted({ what: rpc, needed: null, reason });

const ownerOf = (model: ReadModel, session: AgentSession): ScheduleOwner => {
  const held = heldGrant(model, session.id);

  return {
    creator: Starter.cases.AgentSession.make({ sessionId: session.id }),
    chain: [...starterChain(model, session.id)],
    authority: ScheduleAuthority.cases.Agent.make({
      grant: GRANT_KINDS.filter((kind) => kind === "schedule" || held.has(kind)),
      held: scheduleHeld(model, session),
      permissionMode: session.permissionMode,
    }),
  };
};

/** Says which action an Approval is for, above what the Schedule does. */
const ACTION_TEXT: Readonly<Record<ScheduleAction, (id: string) => string>> = {
  change: (id) => `Changes ${id} to:`,
  pause: (id) => `Pauses ${id}`,
  resume: (id) => `Resumes ${id}`,
  cancel: (id) => `Cancels ${id}`,
  runNow: (id) => `Runs ${id} now`,
};

/** Change, resume and run now send a Schedule's message; pause and cancel only narrow it. */
const SENDS: ReadonlySet<ScheduleAction> = new Set(["change", "resume", "runNow"]);

export const FOREIGN_CHAIN_REFUSAL =
  "Another session's Starter chain made this Schedule: only that chain, or the user, can change, resume or run it. Pause or cancel it instead.";

export const OTHER_SESSION_REFUSAL =
  "This Schedule sends Turns into another session: only that session, or the user, can change, resume or run it. Pause or cancel it instead.";

/**
 * Outside the maker's Starter chain, even with the Workspace Grant, a session only pauses or
 * cancels; an own-session Schedule is its target session's alone, even within the chain.
 */
const ownerOnlyRefusal = (
  model: ReadModel,
  schedule: Schedule,
  caller: AgentSession,
  action: ScheduleAction
) => {
  if (!SENDS.has(action)) return null;

  if (!madeInChainOf(model, schedule, caller.id)) return FOREIGN_CHAIN_REFUSAL;

  if (Predicate.isTagged(schedule.target, "OwnSession") && schedule.target.sessionId !== caller.id)
    return OTHER_SESSION_REFUSAL;

  return action !== "change" && schedule.state === "paused" && schedule.pauseReason === "user"
    ? "The user paused this Schedule: only the user can resume or run it."
    : null;
};

/** A new own-session target is the caller's session, and the session that made the Schedule. */
const retargetRefusal = (
  model: ReadModel,
  schedule: Schedule,
  caller: AgentSession,
  target: ScheduleTarget
) =>
  scheduleTargetRefusal(model, caller, schedule.workspaceId, target) ??
  (Predicate.isTagged(target, "OwnSession") && target.sessionId !== schedule.chain[0]
    ? "An own-session Schedule sends Turns only into the session that made it; make a new Schedule there instead."
    : null);

const actionRefusal = (
  model: ReadModel,
  schedule: Schedule,
  caller: AgentSession,
  action: ScheduleAction,
  change: ScheduleChange | undefined
) =>
  ownerOnlyRefusal(model, schedule, caller, action) ??
  exceedsRefusal(model, schedule, caller, action, change?.target ?? schedule.target) ??
  (change?.target === undefined ? null : retargetRefusal(model, schedule, caller, change.target));

/** The Schedules `by` may see, for `schedules.list`. */
export const visibleSchedules = (
  model: ReadModel,
  schedules: Iterable<Schedule>,
  by: Actor
): ReadonlyArray<Schedule> => [...schedules].filter((s) => scheduleVisible(model, s, by));

const scheduleGrantRevoked = (model: ReadModel, creator: AgentSession, held: string) => {
  if (held === "session") return !creator.grant.includes("schedule");

  return held === "workspace" && !workspaceHolds(model, creator.workspaceId, "schedule");
};

const creatorOf = (model: ReadModel, schedule: Schedule) => {
  const id = schedule.chain[0];

  if (
    id === undefined ||
    !Predicate.isTagged(schedule.creator, "AgentSession") ||
    schedule.creator.sessionId !== id ||
    schedule.chain.some((link) => !model.sessions.has(link))
  )
    return undefined;

  return model.sessions.get(id)?.session;
};

/** The Host records this reason on the cancelled queued Turn. */
export const MODE_WIDENED = "This session's permission mode was widened to ";

/** The own session's permission mode, when it was widened past the one the Schedule froze. */
export const widenedModeRefusal = (
  model: ReadModel,
  sessionId: SessionId,
  frozen: PermissionMode
): string | null => {
  const mode = model.sessions.get(sessionId)?.session.permissionMode;

  return mode !== undefined && modeRank(mode) > modeRank(frozen)
    ? `${MODE_WIDENED}${mode} since the Schedule was made in ${frozen}.`
    : null;
};

/** A new session's start against its maker as it is now: archived, a Subagent, or lowered. */
const makerNowRefusal = (creator: AgentSession, mode: PermissionMode) => {
  if (creator.state === "archived")
    return "The session that made this Schedule is archived, so it no longer starts sessions.";

  if (creator.subagent !== undefined) return SUBAGENT_SCHEDULE_REFUSAL;

  return modeRank(mode) > modeRank(creator.permissionMode)
    ? `The session that made this Schedule now runs in ${creator.permissionMode}, below the ${mode} it would start a session in.`
    : null;
};

const targetBeyondRefusal = (
  model: ReadModel,
  schedule: Schedule,
  creator: AgentSession,
  authority: Extract<ScheduleAuthority, { _tag: "Agent" }>
) => {
  const { target } = schedule;

  if (Predicate.isTagged(target, "OwnSession"))
    return target.sessionId === schedule.chain[0]
      ? widenedModeRefusal(model, target.sessionId, authority.permissionMode)
      : "This Schedule's target is not the session that made it.";

  if (!authority.grant.includes("start"))
    return "This Schedule was made without the start Grant, so it can't start a session.";

  if (modeRank(target.start.permissionMode) > modeRank(authority.permissionMode))
    return `This Schedule would start a session in ${target.start.permissionMode}, above the ${authority.permissionMode} it was made with.`;

  if (startsWithDaybreak(target) && !creator.daybreak)
    return "The session that made this Schedule now runs without Daybreak, so it can't start one with it.";

  return makerNowRefusal(creator, target.start.permissionMode);
};

/**
 * Why an agent's Schedule may no longer fire: the sessions that made it are gone, or a Grant it
 * was made under was revoked, or its target reaches past what it was made with.
 */
export const scheduleAuthorityRefusal = (model: ReadModel, schedule: Schedule): string | null => {
  const { authority } = schedule;

  if (!ScheduleAuthority.guards.Agent(authority)) return null;
  const creator = creatorOf(model, schedule);

  if (creator === undefined)
    return "The session that made this Schedule, or one of its Starters, is gone.";

  if (creator.workspaceId !== schedule.workspaceId)
    return "The session that made this Schedule is in another Workspace.";

  if (scheduleGrantRevoked(model, creator, authority.held))
    return "The schedule Grant this Schedule was made under was revoked.";
  const held = heldGrant(model, creator.id);
  const revoked = authority.grant.find((kind) => kind !== "schedule" && !held.has(kind));

  if (revoked !== undefined)
    return `The ${revoked} Grant this Schedule was made under was revoked.`;

  return targetBeyondRefusal(model, schedule, creator, authority);
};

/** Running sessions started by the agent Schedules that `maker` or a session it started made. */
export const runningStartedBySchedulesOf = (model: ReadModel, maker: SessionId) =>
  [...model.sessions.values()].filter(
    ({ session: { starter, state } }) =>
      Predicate.isTagged(starter, "Schedule") &&
      starter.chain.includes(maker) &&
      countsAsRunning(state)
  ).length;

/**
 * A Schedule is a Starter: its running sessions against the start limit. An agent's Schedules
 * share one such budget across their Starter chain, apart from the agents' own start budget.
 */
export const scheduleStartRefusal = (model: ReadModel, schedule: Schedule): string | null => {
  if (!Predicate.isTagged(schedule.target, "NewSession")) return null;
  const limit = model.sessionStartLimit ?? 5;

  if (ScheduleAuthority.guards.Agent(schedule.authority)) {
    // Each chain session's own start limit, as the user set it, bounds its Schedules too.
    for (const id of schedule.chain) {
      const own = model.sessions.get(id)?.session.startLimit ?? limit;

      if (runningStartedBySchedulesOf(model, id) >= own)
        return `The Schedules this session and its Starters made already have ${own} running sessions; stop one or ask the user to raise the start limit.`;
    }

    return null;
  }

  return runningStartedBySchedule(model, schedule.id) >= limit
    ? `This Schedule already has ${limit} running sessions; stop one or ask the user to raise the start limit.`
    : null;
};

export const runningStartedBySchedule = (model: ReadModel, scheduleId: ScheduleId) =>
  [...model.sessions.values()].filter(
    ({ session: { starter, state } }) =>
      Predicate.isTagged(starter, "Schedule") &&
      starter.scheduleId === scheduleId &&
      countsAsRunning(state)
  ).length;

/** The check D1 runs before each firing, manual or not; null lets it fire. */
export const fireRefusal = (model: ReadModel, schedule: Schedule): FireRefusal | null => {
  const revoked = scheduleAuthorityRefusal(model, schedule);

  if (revoked !== null) return { reason: "revoked", detail: revoked };
  const limit = scheduleStartRefusal(model, schedule);

  return limit === null ? null : { reason: "limit", detail: limit };
};

/** What the policy reads from the rest of the Daemon; the integration supplies the live ones. */
export interface ScheduleAuthorityDeps {
  /** The committed model as it is now, read again after an Approval waits. */
  readonly model: Effect.Effect<ReadModel>;
  /** `Engine.authorizeSessionAction`: a remembered Grant passes, else a Grant Approval. */
  readonly authorizeSessionAction: (
    sessionId: SessionId,
    action: SessionAction
  ) => Effect.Effect<void, NotGranted | NotFound>;
  /** `schedules.agentLimit` as it stands (`readAgentLimit`). */
  readonly agentLimit: Effect.Effect<number>;
  /** The folded Schedules: active, paused and done (D1's `model.schedules`). */
  readonly schedulesOf: (model: ReadModel) => Iterable<Schedule>;
  /** Why a session may schedule nothing now (a paired Sweep's pair, an Inspector); null lets it. */
  readonly withheld?: (model: ReadModel, sessionId: SessionId) => Effect.Effect<string | null>;
}

/** `schedules.agentLimit` from Host Settings, its default when unset or unreadable. */
export const readAgentLimit = (path?: string) =>
  Effect.sync(() => {
    const value = Schema.decodeUnknownOption(ScheduleAgentLimit)(
      hostSettings(path).get(SCHEDULE_AGENT_LIMIT_KEY).value
    );

    return Option.getOrElse(value, () => DEFAULT_SCHEDULE_AGENT_LIMIT);
  });

/**
 * The live Schedule policy (ADR 0145) in the shape of D1's `ScheduleAuthorityPolicy`:
 * `admit` a create, `authorize` an action, `sees` for lookups and lists, `check` before a firing.
 */
export const scheduleAuthorityOf = (deps: ScheduleAuthorityDeps) => {
  const agentCaller = Effect.fnUntraced(function* (by: Actor, rpc: string, model?: ReadModel) {
    if (by.kind === "agentUnattributed") return yield* refuse(rpc, unattributedReason);

    if (by.kind !== "agentSession") return yield* refuse(rpc, "Only the user can do this.");
    const now = model ?? (yield* deps.model);
    const session = now.sessions.get(by.sessionId)?.session;

    if (session === undefined) return yield* new NotFound({ what: "session", id: by.sessionId });

    return { model: now, session };
  });

  const limitFor = (model: ReadModel, chain: ReadonlyArray<SessionId>, except?: ScheduleId) =>
    Effect.map(deps.agentLimit, (limit) =>
      scheduleLimitRefusal(deps.schedulesOf(model), chain, limit, except)
    );

  /** A session that may schedule nothing now: refused, whatever Grant it holds. */
  const withheldFrom = (rpc: string, model: ReadModel, session: AgentSession) =>
    Effect.flatMap(deps.withheld?.(model, session.id) ?? Effect.succeed(null), (reason) =>
      reason === null ? Effect.void : Effect.fail(refuse(rpc, reason))
    );

  /** A create: an agent's needs the `schedule` Grant and may not exceed the agent. */
  const admit = Effect.fnUntraced(function* (
    input: Omit<ScheduleCreateInput, "scheduleId">,
    by: Actor,
    model: ReadModel
  ) {
    const rpc = "schedules.create";

    if (by.kind === "user") return USER_OWNER;
    const before = yield* agentCaller(by, rpc, model);
    yield* withheldFrom(rpc, model, before.session);
    const refusal = scheduleTargetRefusal(model, before.session, input.workspaceId, input.target);

    if (refusal !== null) return yield* refuse(rpc, refusal);
    const limited = yield* limitFor(model, [...starterChain(model, before.session.id)]);

    if (limited !== null) return yield* limited;
    const paused = userPausedFor(model, deps.schedulesOf(model), by);
    yield* deps.authorizeSessionAction(before.session.id, {
      rpc,
      detail: `${pausedNote(paused, "a new schedule")}${scheduleDescription(model, input)}`,
      ask: paused.length > 0,
    });

    // The Approval may have waited: settle the owner on the session as it is now.
    const after = yield* agentCaller(by, rpc);

    const again = scheduleTargetRefusal(
      after.model,
      after.session,
      input.workspaceId,
      input.target
    );

    if (again !== null) return yield* refuse(rpc, again);

    return ownerOf(after.model, after.session);
  });

  /** change, pause, resume, cancel, run now; one the caller may not see is `ScheduleUnknown`. */
  const authorize = Effect.fnUntraced(function* (
    schedule: Schedule,
    action: ScheduleAction,
    by: Actor,
    options: { readonly change?: ScheduleChange; readonly model?: ReadModel } = {}
  ) {
    const rpc = `schedules.${action}`;

    if (by.kind === "user") return;
    const unknown = new ScheduleUnknown({ id: schedule.id });

    const { model, session } = yield* agentCaller(by, rpc, options.model).pipe(
      Effect.catchTag("NotFound", () => Effect.fail(unknown))
    );

    if (!scheduleVisible(model, schedule, by)) return yield* unknown;

    if (SENDS.has(action)) yield* withheldFrom(rpc, model, session);
    const refusal = actionRefusal(model, schedule, session, action, options.change);

    if (refusal !== null) return yield* refuse(rpc, refusal);

    if (action === "resume" && schedule.state !== "active") {
      const limited = yield* limitFor(model, schedule.chain, schedule.id);

      if (limited !== null) return yield* limited;
    }

    const replaces = replacing(schedule, action, options.change);

    const paused =
      replaces === null ? [] : userPausedFor(model, deps.schedulesOf(model), by, replaces);

    if (!SENDS.has(action) && paused.length === 0) return;

    const described = scheduleDescription(
      model,
      {
        workspaceId: schedule.workspaceId,
        message: options.change?.message ?? schedule.message,
        rule: options.change?.rule ?? schedule.rule,
        zone: options.change?.zone ?? schedule.zone,
        target: options.change?.target ?? schedule.target,
        endsAt: options.change?.endsAt === undefined ? schedule.endsAt : options.change.endsAt,
        graceSeconds:
          options.change?.graceSeconds === undefined
            ? schedule.graceSeconds
            : options.change.graceSeconds,
      },
      session.id
    );

    yield* deps
      .authorizeSessionAction(session.id, {
        rpc,
        detail: `${action === "cancel" ? "" : pausedNote(paused, `changing ${schedule.shortId}`)}${ACTION_TEXT[action](schedule.shortId)}\n${described}`,
        ask: paused.length > 0,
      })
      .pipe(Effect.catchTag("NotFound", () => Effect.fail(unknown)));
  });

  /** `authorize`'s own rules on the model as it is now: null lets the action commit. */
  const refusedAtCommit = (
    model: ReadModel,
    schedule: Schedule,
    action: ScheduleAction,
    by: Actor,
    change?: ScheduleChange
  ): NotGranted | null => {
    if (by.kind === "user") return null;

    const session =
      by.kind === "agentSession" ? model.sessions.get(by.sessionId)?.session : undefined;

    const refusal =
      session === undefined
        ? "The session that asked is gone."
        : actionRefusal(model, schedule, session, action, change);

    return refusal === null ? null : refuse(`schedules.${action}`, refusal);
  };

  return {
    admit,
    authorize,
    refusedAtCommit,
    userPaused: (model: ReadModel, by: Actor, action?: Replacing) =>
      userPausedFor(model, deps.schedulesOf(model), by, action).map((s) => s.id),
    sees: (schedule: Schedule, by: Actor, model: ReadModel) => scheduleVisible(model, schedule, by),
    check: (schedule: Schedule, model: ReadModel) => fireRefusal(model, schedule),
    /** Inside the commit: a create or resume that would pass the limit writes nothing. */
    limitAtCommit: (
      model: ReadModel,
      admitted: Pick<ScheduleOwner, "chain" | "authority"> & { readonly id?: ScheduleId },
      action: "create" | "resume"
    ) =>
      ScheduleAuthority.guards.Agent(admitted.authority)
        ? Effect.runSync(
            limitFor(model, admitted.chain, action === "resume" ? admitted.id : undefined)
          )
        : null,
  };
};
