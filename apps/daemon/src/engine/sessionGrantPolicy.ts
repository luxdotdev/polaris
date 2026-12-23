/** Session Grants and Starter accounting, decided against the committed model (ADR 0119). */
import {
  accessFor,
  type Actor,
  type AgentSession,
  type Command,
  type DomainEvent,
  type GrantKind,
  PermissionMode,
  type SessionId,
  type SessionSubagent,
  type Starter,
  type SessionState,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { childStopPending, CHILD_STOP_PENDING } from "./session.childStop.ts";
import { navigatedLeads } from "../constellation/navigator/budget.ts";
import { workingTurn, type ReadModel, type SessionRecord } from "../store/model.ts";
import { SUBAGENT_CREATION_REFUSAL } from "../subagents/admission.ts";

const SETTINGS_COMMANDS = new Set(["SetModel", "SetPermissionMode", "SetResumeAtReset"]);

const SETTINGS_RPCS = new Set([
  "settings.set",
  "sessions.setAutoArchive",
  "sessions.setIdleCompaction",
  "sessions.setSuggestedReplies",
  "sessions.setVisuals",
  "constellation.defaults.set",
  "review.setReviewerSettings",
  "attachments.setSettings",
  "traces.setSettings",
]);

const SETTING_GROUPS = [
  "reviewer",
  "constellation",
  "attachments",
  "visuals",
  "sessions.autoArchive",
  "sessions.idleCompaction",
  "sessions.suggestedReplies",
  "sessions.defaults",
  "traces",
];

/** Each asks for the `schedule` Grant; pause, cancel and list only narrow or read (ADR 0145). */
const SCHEDULE_RPCS = new Set([
  "schedules.create",
  "schedules.change",
  "schedules.resume",
  "schedules.runNow",
]);

const SCHEDULE_READ_RPCS = new Set(["schedules.pause", "schedules.cancel", "schedules.list"]);

/** Checked by the Schedules service itself, which can show the Schedule in the Approval. */
export const isScheduleRpc = (rpc: string) => SCHEDULE_RPCS.has(rpc) || SCHEDULE_READ_RPCS.has(rpc);

/** A cancel the user must answer asks for the Grant a create does. */
const scheduleGrant = (rpc: string, ask: boolean | undefined): GrantKind =>
  SCHEDULE_RPCS.has(rpc) || ask === true ? "schedule" : "read";

const hostSettingGrant = (settingKey: string | undefined): GrantKind | "client" => {
  if (settingKey === undefined || settingKey === "sessions.defaults") return "client";

  if (settingKey.endsWith(".permissionMode")) return "client";

  return SETTING_GROUPS.some((key) => settingKey === key || settingKey.startsWith(`${key}.`))
    ? "settings"
    : "client";
};

export interface SessionAction {
  readonly rpc: string;
  readonly command?: Command;
  readonly settingKey?: string | undefined;
  /** What the Grant Approval shows when the action isn't a Command, such as a Schedule. */
  readonly detail?: string;
  /** The user answers this one each time: a remembered Grant doesn't pass it, nor is it remembered. */
  readonly ask?: boolean;
}

export const sessionActionGrant = ({
  rpc,
  command,
  settingKey,
  ask,
}: SessionAction): GrantKind | "open" | "client" => {
  if (rpc === "settings.set") return hostSettingGrant(settingKey);

  if (rpc === "clientSettings.set") return "settings";

  if (isScheduleRpc(rpc)) return scheduleGrant(rpc, ask);

  if (rpc === "dispatch" && command !== undefined) {
    if (
      Predicate.isTagged(command, "StartSession") &&
      (command.origin != null ||
        command.reviewSubject != null ||
        Predicate.isTagged(command.placement, "ReviewCheckout"))
    )
      return "client";

    if (SETTINGS_COMMANDS.has(command._tag)) return "settings";

    if (
      Predicate.isTagged(command, "StopBackgroundTasks") ||
      Predicate.isTagged(command, "StopSubagent")
    )
      return "turn";
  }

  if (SETTINGS_RPCS.has(rpc)) return "settings";

  return accessFor(rpc, command?._tag ?? null).access;
};

/**
 * The session and its Starters. A session an agent's Schedule started continues with the agent
 * that made it, for Grants, the Schedule limit and the start budget (ADR 0145).
 */
export const starterChain = (model: ReadModel, sessionId: SessionId): ReadonlySet<SessionId> => {
  const chain = new Set<SessionId>();
  let next: SessionId | undefined = sessionId;

  while (next !== undefined && !chain.has(next)) {
    chain.add(next);
    const starter: Starter | undefined = model.sessions.get(next)?.session.starter;

    if (Predicate.isTagged(starter, "AgentSession")) next = starter.sessionId;
    else next = Predicate.isTagged(starter, "Schedule") ? starter.chain[0] : undefined;
  }

  return chain;
};

/**
 * The sessions whose start budget `session` spends: its agent Starter's chain. A session a
 * Schedule started spends the Schedule's budget instead, but its own starts spend its maker's.
 */
const spendsFrom = (model: ReadModel, session: AgentSession): ReadonlySet<SessionId> =>
  Predicate.isTagged(session.starter, "AgentSession")
    ? starterChain(model, session.starter.sessionId)
    : new Set();

export const inStarterChain = (model: ReadModel, caller: SessionId, target: SessionId) =>
  starterChain(model, target).has(caller) || starterChain(model, caller).has(target);

const modeRank = (mode: PermissionMode) => PermissionMode.literals.indexOf(mode);

export const capPermission = (mode: PermissionMode, ceiling: PermissionMode) =>
  modeRank(mode) > modeRank(ceiling) ? ceiling : mode;

export const subagentParent = (model: ReadModel, record: SessionRecord) => {
  const link = record.session.subagent;

  return link === undefined ? undefined : model.sessions.get(link.parentSessionId)?.session;
};

const parentCapRefusal = (parent: AgentSession | undefined, mode: PermissionMode) => {
  if (parent === undefined) return "The Polaris Subagent's parent is missing.";

  return capPermission(mode, parent.permissionMode) !== mode
    ? "A Polaris Subagent can't run above its parent's permission mode."
    : null;
};

export const subagentModeRefusal = (
  model: ReadModel,
  record: SessionRecord,
  mode: PermissionMode
) =>
  record.session.subagent === undefined
    ? null
    : parentCapRefusal(subagentParent(model, record), mode);

export const subagentTurnRefusal = (model: ReadModel, record: SessionRecord) => {
  if (record.session.subagent === undefined) return null;

  if (childStopPending(record)) return CHILD_STOP_PENDING;
  const parent = subagentParent(model, record);

  return parent?.state === "archived"
    ? "The Polaris Subagent's parent was archived."
    : parentCapRefusal(parent, record.session.permissionMode);
};

/** Only trusted Daemon dispatch code can supply this context, not a wire Command. */
export type SubagentDispatch = { readonly start: SessionSubagent } | { readonly control: true };

export type SubagentPairing = (model: ReadModel, caller: SessionId) => boolean;

export const loadSubagentPairing = Effect.promise(async (): Promise<SubagentPairing> => {
  const { pairingVisibility } = await import("../constellation/sweeps/visibility.ts");

  return (model, caller) => pairingVisibility(model, caller).sides.length > 0;
});

/** The only Grant exemption for the Polaris Subagent tool; recheck against the committed model. */
export const subagentActionRefusal = (
  model: ReadModel,
  caller: SessionId | undefined,
  command: Command,
  action: SubagentDispatch,
  isPair: SubagentPairing | undefined
): string | null => {
  const parent = caller === undefined ? undefined : model.sessions.get(caller);

  if (parent === undefined || parent.session.state === "archived")
    return "This parent session has stopped or been archived.";

  if (parent.session.subagent !== undefined)
    return "A Polaris Subagent can't spawn another Polaris Subagent (depth limit 1).";

  if (isPair === undefined) return "Polaris Subagent admission is unavailable.";

  if (isPair(model, parent.session.id))
    return "A pair in a running paired Sweep works alone until its review settles.";

  return "start" in action
    ? subagentStartRefusal(model, parent, command, action.start)
    : subagentControlRefusal(model, parent.session.id, command);
};

const subagentStartRefusal = (
  model: ReadModel,
  parent: SessionRecord,
  command: Command,
  link: SessionSubagent
) => {
  if (
    !Predicate.isTagged(command, "StartSession") ||
    parent.session.id !== link.parentSessionId ||
    command.workspaceId !== parent.session.workspaceId ||
    command.origin != null ||
    command.reviewSubject != null ||
    (!Predicate.isTagged(command.placement, "InPlace") &&
      !Predicate.isTagged(command.placement, "NewWorktree"))
  )
    return "A Polaris Subagent starts only in its parent's Workspace and checkout or a new Worktree.";

  const turn = workingTurn(parent);

  if (turn?.id !== link.parentTurnId || turn.interruptRequestedAt != null)
    return "No active parent Turn can start a Subagent.";

  if (
    capPermission(command.permissionMode, parent.session.permissionMode) !== command.permissionMode
  )
    return `${command.harness} can't run this Subagent above its parent's permission mode.`;

  for (const {
    session: { subagent },
  } of model.sessions.values()) {
    if (subagent?.parentSessionId === link.parentSessionId && subagent.name === link.name)
      return `A Polaris Subagent named "${link.name}" already exists under this session.`;
  }

  return null;
};

const subagentControlRefusal = (model: ReadModel, parent: SessionId, command: Command) => {
  if (!Predicate.isTagged(command, "SendTurn") && !Predicate.isTagged(command, "Interrupt"))
    return "This command isn't a Polaris Subagent action.";

  if (Predicate.isTagged(command, "Interrupt") && command.force === true)
    return "The Subagent tool cannot restart a Harness server.";

  return model.sessions.get(command.sessionId)?.session.subagent?.parentSessionId === parent
    ? null
    : "A Polaris Subagent can only be controlled by its own parent.";
};

const targetOf = ({ command }: SessionAction) =>
  command !== undefined && "sessionId" in command ? command.sessionId : null;

export const subagentCreationRefusal = (
  model: ReadModel,
  caller: SessionId | undefined,
  command: Command
): string | null =>
  caller !== undefined &&
  (Predicate.isTagged(command, "StartSession") || Predicate.isTagged(command, "ForkSession")) &&
  model.sessions.get(caller)?.session.subagent !== undefined
    ? SUBAGENT_CREATION_REFUSAL
    : null;

/** Refusals no Grant Approval can lift (ADR 0119, ADR 0143). */
export const sessionActionRefusal = (
  model: ReadModel,
  caller: SessionId,
  input: SessionAction
): string | null => {
  const { command } = input;
  const own = model.sessions.get(caller)?.session.permissionMode;

  if (input.rpc !== "dispatch" || command === undefined || own === undefined) return null;
  const creation = subagentCreationRefusal(model, caller, command);

  if (creation !== null) return creation;

  const mode =
    Predicate.isTagged(command, "StartSession") || Predicate.isTagged(command, "SetPermissionMode")
      ? command.permissionMode
      : null;

  if (mode !== null && modeRank(mode) > modeRank(own))
    return `This session runs in ${own}; only the user can give a session ${mode}.`;

  const target = targetOf(input);

  if (
    SETTINGS_COMMANDS.has(command._tag) &&
    target !== null &&
    target !== caller &&
    !inStarterChain(model, caller, target)
  )
    return "A session can change only itself and the sessions in its Starter chain.";

  return null;
};

export const sessionActionAllowed = (model: ReadModel, caller: SessionId, input: SessionAction) => {
  if (input.ask === true || sessionActionRefusal(model, caller, input) !== null) return false;
  const needed = sessionActionGrant(input);

  if (needed === "open") return true;

  if (needed === "client" || needed === "approve" || needed === "voice") return false;
  const record = model.sessions.get(caller);

  if (record === undefined) return false;

  const target = targetOf(input);

  if (needed === "turn" && (target === null || !inStarterChain(model, caller, target)))
    return false;

  // A remembered Grant covers starts in the caller's own Workspace; another Workspace asks.
  if (
    Predicate.isTagged(input.command, "StartSession") &&
    input.command.workspaceId !== record.session.workspaceId
  )
    return false;
  const workspace = model.workspaces.get(record.session.workspaceId);

  return record.session.grant.includes(needed) || workspace?.sessionGrant.includes(needed) === true;
};

export const countsAsRunning = (state: SessionState) => state === "starting" || state === "working";

export const startBudgetRefusal = (
  model: ReadModel,
  starter: SessionId,
  waking?: SessionId
): string | null => {
  for (const id of starterChain(model, starter)) {
    const limit = model.sessions.get(id)?.session.startLimit ?? model.sessionStartLimit ?? 5;
    const count = runningStartedBy(model, id, waking);

    if (count >= limit)
      return `Session ${id} has reached its start budget of ${limit} running sessions. Stop a session or ask the user to raise the limit.`;
  }

  return null;
};

/** A wake-up spends a slot too; a pending Approval never reserves one. */
export const wakingBudgetRefusal = (
  model: ReadModel,
  record: SessionRecord | undefined,
  events: ReadonlyArray<DomainEvent>
) => {
  if (
    record === undefined ||
    countsAsRunning(record.session.state) ||
    record.session.worker != null ||
    record.session.subagent !== undefined ||
    navigatedLeads(model.constellations, model.sessions).has(record.session.id) ||
    !events.some(
      (event) => Predicate.isTagged(event, "SessionStateChanged") && countsAsRunning(event.state)
    )
  )
    return null;
  const { starter, id } = record.session;

  if (Predicate.isTagged(starter, "AgentSession"))
    return startBudgetRefusal(model, starter.sessionId, id);

  return Predicate.isTagged(starter, "Schedule") ? scheduleWakeRefusal(model, starter, id) : null;
};

/** A Schedule-started session wakes into its maker chain's shared Schedule budget (V-336). */
const scheduleWakeRefusal = (
  model: ReadModel,
  starter: Extract<Starter, { _tag: "Schedule" }>,
  waking: SessionId
): string | null => {
  for (const maker of starter.chain) {
    const limit = model.sessions.get(maker)?.session.startLimit ?? model.sessionStartLimit ?? 5;
    let count = 0;

    for (const { session } of model.sessions.values())
      if (
        session.id !== waking &&
        Predicate.isTagged(session.starter, "Schedule") &&
        session.starter.chain.includes(maker) &&
        countsAsRunning(session.state)
      )
        count++;

    if (count >= limit)
      return `The Schedules session ${maker} and its Starters made already have ${limit} running sessions. Stop a session or ask the user to raise the limit.`;
  }

  return null;
};

export const runningStartedBy = (
  model: ReadModel,
  starter: SessionId,
  waking?: SessionId
): number => {
  let count = 0;
  const leads = navigatedLeads(model.constellations, model.sessions);

  for (const { session } of model.sessions.values()) {
    if (
      session.id !== waking &&
      session.id !== starter &&
      session.worker == null &&
      session.subagent === undefined &&
      !leads.has(session.id) &&
      countsAsRunning(session.state) &&
      spendsFrom(model, session).has(starter)
    )
      count++;
  }

  return count;
};

export const startLimitRefusal = (
  model: ReadModel,
  sessionId: SessionId | null,
  limit: number
): string | null => {
  const ids =
    sessionId === null
      ? [...model.sessions.keys()].filter(
          (id) => model.sessions.get(id)?.session.startLimit == null
        )
      : [sessionId];

  return ids.some((id) => runningStartedBy(model, id) > limit)
    ? "Stop sessions before lowering the start limit below the number already running."
    : null;
};

/**
 * What a Remote Agent may decide (ADR 0124): start a session as its own Starter, and send a
 * Turn to a session it started. Anything else is the user's; a reply to another's session
 * needs the user until a Turn-less Approval exists (ENG-1192).
 */
export const remoteAgentRefusal = (
  model: ReadModel,
  command: Command,
  actor: Actor,
  starter: Starter | undefined
): string | null => {
  if (!Predicate.isTagged(actor, "RemoteAgent")) return null;

  if (Predicate.isTagged(command, "StartSession"))
    return Predicate.isTagged(starter, "RemoteAgent") && starter.clientId === actor.clientId
      ? null
      : "A Remote Agent starts sessions only as their Starter.";

  if (Predicate.isTagged(command, "SendTurn")) {
    const target = model.sessions.get(command.sessionId)?.session.starter;

    return Predicate.isTagged(target, "RemoteAgent") && target.clientId === actor.clientId
      ? null
      : "A Remote Agent sends Turns only to sessions it started; only the user can send this one.";
  }

  return "Only the user can do this; Remote Agents start sessions and reply to their own.";
};
