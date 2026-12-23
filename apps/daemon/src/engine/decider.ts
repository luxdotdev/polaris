/**
 * The decider: validates a Client command against the current read model and
 * returns the events that record its intent. It is pure; everything it needs
 * from the outside world (ids, the clock, resolved attachments, a filesystem
 * probe) arrives in `DecideContext`. Side effects happen after commit, in the
 * reactors (`Engine.ts`).
 *
 * Everything that moves a Session State goes through the session lifecycle
 * machine (`session.ts`); this module builds its inputs and maps its output.
 */
import { turnPickRefusal, forkPick, sessionPick } from "./session.model.ts";
import { basename, join } from "node:path";
import {
  type Actor,
  AgentSession,
  type Attachment,
  Command,
  type CommandId,
  CommandRejected,
  decideTurnAccess,
  teammateCommandRefusal,
  type Grant,
  NotGranted,
  DomainEvent,
  isKnownHarness,
  DAYBREAK_UNAVAILABLE_ON_MODEL,
  NotFound,
  type PermissionMode,
  type RiskSummary,
  type SessionId,
  SessionPlacement,
  Starter,
  type ShareRole,
  type Turn,
  type TurnId,
  Workspace,
  type WorkspaceId,
  WorktreeId,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Result } from "effect";
import {
  lastTurn,
  patchQueuedTurn,
  patchTurn,
  type ReadModel,
  type SessionRecord,
  workingTurn,
} from "../store/model.ts";
import { asideCommandRefusal } from "../aside/reserved.ts";
import { pickCelestial } from "../store/celestial.ts";
import {
  startBudgetRefusal,
  startLimitRefusal,
  wakingBudgetRefusal,
  remoteAgentRefusal,
  subagentActionRefusal,
  subagentCreationRefusal,
  subagentTurnRefusal,
  type SubagentDispatch,
  type SubagentPairing,
} from "./sessionGrantPolicy.ts";
import type { PathProbe } from "./pathProbe.ts";
import { userTurn } from "./session.turns.ts";
import { stopScope } from "./session.interrupt.ts";
import { reviewDeciders } from "./review.ts";
import { commentDeciders } from "./comments.ts";
import { type PairConfinement, pairConfinementRefusal } from "./pairConfinement.ts";
import { decideSession, type SessionInput } from "./session.ts";
import type { BarredTurn } from "./session.inputs.ts";
import { endChildWork, parentArchived } from "../subagents/spawn/lifetime.ts";
import { setPermissionMode, unarchiveAtCappedMode } from "../subagents/spawn/permissions.ts";

export { stateChanged } from "./session.ts";

export interface DecideContext {
  readonly commandId: CommandId;
  readonly now: string;
  /** Label of the Client device that sent it (`ApprovalResolved.resolvedBy`; a Teammate's name instead). */
  readonly deviceLabel: string;
  /** Who sent it: stamped on the session starts, Turns and approvals it records. */
  readonly actor: Actor;
  readonly extensionGrant?: Grant | null;
  readonly agentSessionId?: SessionId | undefined;
  readonly subagentAction?: SubagentDispatch | undefined;
  readonly subagentPairing?: SubagentPairing | undefined;
  /** Loaded for every agent caller: a pair of running paired Sweeps works alone. */
  readonly pairConfinement?: PairConfinement | undefined;
  readonly starter?: Starter | undefined;
  /** A Teammate's Share role on the session; null for the owner's Clients (`mayResolveComment`). */
  readonly shareRole?: ShareRole | null;
  /** For SendTurn: the session is shared, so a Turn sent with one in flight joins its queue. */
  readonly shared?: boolean;
  /** For a Teammate's SendTurn: whether their live Share holds `approve` (`teammateApproves`). */
  readonly teammateApproves?: boolean | null;
  /** For ResumeQueue: the queued Turns whose sender lost access since (`queueAccess.ts`). */
  readonly barred?: ReadonlyArray<BarredTurn>;
  /** Fresh ids, used only by the commands that create something. */
  readonly newTurnId: TurnId;
  readonly newWorkspaceId: WorkspaceId;
  /** Attachments of StartSession / SendTurn / Steer, resolved from the AttachmentStore. */
  readonly attachments: ReadonlyArray<Attachment>;
  /** For RegisterWorkspace: what is at `path`. */
  readonly pathProbe: PathProbe | null;
  /** For Steer: whether the session's Harness supports it. */
  readonly canSteer: boolean;
  /** For Steer: whether the session's Harness takes attachments in a steer. */
  readonly canSteerAttachments?: boolean;
  /** For SetModel: whether the session's Harness can change Model mid-session. */
  readonly canSwitchModel: boolean;
  readonly daybreakCheck?: { readonly refusal: string | null } | undefined;
  /** For StopBackgroundTasks: whether the session's Harness can stop its background tasks. */
  readonly canStopBackground: boolean;
  /** For BackgroundCommand: whether the Harness can, and the ids of the commands running now. */
  readonly canBackgroundCommand: boolean;
  /** For StopSubagent: whether the session's Harness can stop one Subagent. */
  readonly canStopSubagent?: boolean;
  readonly runningCommands: ReadonlyArray<string>;
  /** For RunShellCommand: whether the session's Harness reads the user's shell commands. */
  readonly canRunShellCommand?: boolean;
  /** For CompactSession: whether a `/compact` Turn compacts the session's Harness. */
  readonly canCompact?: boolean;
  /** For StartSession and SetPermissionMode: why the Harness can't keep the mode; null if it can. */
  readonly modeRefusal?: string | null;
  readonly argvMode?: {
    readonly running: { readonly turnId: TurnId; readonly mode: PermissionMode } | null;
  };
  /** Fork mode depends on the parent's mode in the commit's current model. */
  readonly forkRefusedModes?: Partial<Record<PermissionMode, string>> | undefined;
  /**
   * The Turn the command names, looked up in memory or SQL (null if unknown):
   * ForkSession's `fromTurnId`, AcceptTurns' `throughTurnId`, AddComment's anchor Turn.
   */
  readonly namedTurn: Turn | null;
  /** For RecordVerdict: the Risk Summary it names (null if unknown). */
  readonly judgedSummary: RiskSummary | null;
}

export type Decision = Effect.Effect<
  ReadonlyArray<DomainEvent>,
  CommandRejected | NotFound | NotGranted
>;

/** Worktree ids are derived from the path, so every observer of a path agrees on its id. */
export const worktreeIdFor = (path: string): WorktreeId =>
  WorktreeId.make(`wt_${Bun.hash(path).toString(16)}`);

/**
 * The branch of a Fork's own Worktree: `polaris/fork-<8 hex>`, derived from the
 * Fork's session id so the decider and the reactor agree on it.
 */
export const forkBranch = (sessionId: SessionId): string =>
  `polaris/fork-${Bun.hash(sessionId).toString(16).padStart(16, "0").slice(0, 8)}`;

export const titleFromPrompt = (prompt: string): string => {
  const line = prompt.trim().split("\n")[0]?.trim() ?? "";

  if (line === "") return "New session";

  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
};

/** What the engine sends the Harness when the user continues an Interrupted Turn. */
export const CONTINUE_PROMPT = "Continue from where you left off.";

type CommandOf<Tag extends Command["_tag"]> = Extract<Command, { _tag: Tag }>;

/** What each command's decision can use: the model, the context, and the verdicts. */
export interface Deciding {
  readonly model: ReadModel;
  readonly ctx: DecideContext;
  readonly reject: (reason: string) => Decision;
  readonly notFound: (what: string, id: string) => Decision;
  readonly ok: (...events: ReadonlyArray<DomainEvent>) => Decision;
  readonly withSession: (sessionId: SessionId, f: (record: SessionRecord) => Decision) => Decision;
  /** Run the session machine: its events, or its reason to refuse. */
  readonly lifecycle: (record: SessionRecord | undefined, input: SessionInput) => Decision;
  readonly newTurn: (
    session: AgentSession,
    prompt: string,
    attachments?: ReadonlyArray<Attachment>
  ) => Turn;
}

/** The machine decides; the decider says who asked (history: "approved by Raycast"). */
const withActor = (actor: Actor, event: DomainEvent): DomainEvent =>
  Match.value(event).pipe(
    Match.tags({
      SessionCreated: (e) => DomainEvent.cases.SessionCreated.make({ ...e, actor }),
      TurnStarted: (e) =>
        DomainEvent.cases.TurnStarted.make({ turn: patchTurn(e.turn, { actor }), actor }),
      ApprovalResolved: (e) => DomainEvent.cases.ApprovalResolved.make({ ...e, actor }),
      TurnQueued: (e) =>
        DomainEvent.cases.TurnQueued.make({
          turn: patchQueuedTurn(e.turn, { actor }),
        }),
    }),
    Match.orElse((e) => e)
  );

const deciding = (model: ReadModel, ctx: DecideContext): Deciding => {
  const reject = (reason: string) =>
    Effect.fail(new CommandRejected({ commandId: ctx.commandId, reason }));

  const notFound = (what: string, id: string) => Effect.fail(new NotFound({ what, id }));
  const ok = (...events: ReadonlyArray<DomainEvent>): Decision => Effect.succeed(events);

  return {
    model,
    ctx,
    reject,
    notFound,
    ok,
    withSession: (sessionId, f) => {
      const record = model.sessions.get(sessionId);

      return record === undefined ? notFound("session", sessionId) : f(record);
    },
    lifecycle: (record, input) => {
      const invalid = turnPickRefusal(record, input);

      if (invalid !== null) return reject(invalid);
      const decision = decideSession(record, input);

      if (
        record?.session.subagent !== undefined &&
        (input.type === "turn.send" ||
          decision.events.some(DomainEvent.isAnyOf(["TurnStarted", "TurnQueued"])))
      ) {
        const refusal = subagentTurnRefusal(model, record);

        if (refusal !== null) return reject(refusal);
      }

      const refusal = wakingBudgetRefusal(model, record, decision.events);

      if (refusal !== null) return reject(refusal);

      return decision.rejection !== null
        ? reject(decision.rejection)
        : ok(...decision.events.map((event) => withActor(ctx.actor, event)));
    },
    newTurn: (session, prompt, attachments = ctx.attachments) =>
      userTurn(session, { id: ctx.newTurnId, prompt, attachments, at: ctx.now }),
  };
};

const registerWorkspace = (d: Deciding, command: CommandOf<"RegisterWorkspace">): Decision => {
  const probe = d.ctx.pathProbe;

  if (probe === null || !probe.isDirectory) return d.reject(`${command.path} is not a directory`);

  if (probe.gitRefusal !== undefined) return d.reject(probe.gitRefusal);

  for (const workspace of d.model.workspaces.values()) {
    if (workspace.path === command.path) return d.reject(`${command.path} is already registered`);
  }

  const workspace = new Workspace({
    id: d.ctx.newWorkspaceId,
    path: command.path,
    name: command.name ?? basename(command.path),
    isGitRepo: probe.isGitRepo,
    worktreeRoot: `${command.path}.worktrees`,
    hidden: false,
    registeredAt: d.ctx.now,
  });

  return d.ok(DomainEvent.cases.WorkspaceRegistered.make({ workspace }));
};

const setWorkspaceHidden = (d: Deciding, command: CommandOf<"SetWorkspaceHidden">): Decision => {
  const workspace = d.model.workspaces.get(command.workspaceId);

  if (workspace === undefined) return d.notFound("workspace", command.workspaceId);

  if (workspace.hidden === command.hidden) return d.ok();

  const updated = new Workspace({
    id: workspace.id,
    path: workspace.path,
    name: workspace.name,
    isGitRepo: workspace.isGitRepo,
    worktreeRoot: workspace.worktreeRoot,
    sessionGrant: workspace.sessionGrant,
    hidden: command.hidden,
    worktreeSetup: workspace.worktreeSetup,
    registeredAt: workspace.registeredAt,
    missing: workspace.missing,
  });

  return d.ok(DomainEvent.cases.WorkspaceUpdated.make({ workspace: updated }));
};

const removeWorkspace = (d: Deciding, command: CommandOf<"RemoveWorkspace">): Decision => {
  if (!d.model.workspaces.has(command.workspaceId)) {
    return d.notFound("workspace", command.workspaceId);
  }

  for (const record of d.model.sessions.values()) {
    if (record.session.workspaceId !== command.workspaceId || record.session.state === "archived")
      continue;

    if (parentArchived(d.model, record) && workingTurn(record) === undefined) continue;

    return d.reject("archive the Workspace's Agent Sessions before removing it");
  }

  return d.ok(DomainEvent.cases.WorkspaceRemoved.make({ workspaceId: command.workspaceId }));
};

const isUsableBranch = (branch: string) =>
  branch !== "" &&
  !branch.startsWith("/") &&
  !branch.startsWith("-") &&
  !branch.split("/").some((part) => part === ".." || part === ".");

/** Where a new session works: its cwd and Worktree, or the refusal of its placement. */
type Placed = Result.Result<
  { readonly cwd: string; readonly worktreeId: WorktreeId | null },
  Decision
>;

const place = (d: Deciding, workspace: Workspace, placement: SessionPlacement): Placed =>
  SessionPlacement.match<Placed>(placement, {
    InPlace: () => Result.succeed({ cwd: workspace.path, worktreeId: null }),
    NewWorktree: ({ branch: requested }) => {
      if (!workspace.isGitRepo)
        return Result.fail(d.reject("a new Worktree needs a git repository"));
      const branch = requested.trim();

      if (!isUsableBranch(branch)) {
        return Result.fail(d.reject(`"${requested}" is not a usable branch name`));
      }

      const cwd = join(workspace.worktreeRoot, branch);
      const worktreeId = worktreeIdFor(cwd);

      if (d.model.worktrees.has(worktreeId)) {
        return Result.fail(d.reject(`a Worktree already exists at ${cwd}`));
      }

      return Result.succeed({ cwd, worktreeId });
    },
    ExistingWorktree: ({ path }) => {
      const worktree = [...d.model.worktrees.values()].find(
        (w) => w.workspaceId === workspace.id && w.path === path
      );

      if (worktree === undefined) return Result.fail(d.notFound("worktree", path));

      return Result.succeed({ cwd: worktree.path, worktreeId: worktree.id });
    },
    ReviewCheckout: ({ checkoutId }) => {
      const checkout = d.model.reviewCheckouts.get(checkoutId);

      if (checkout === undefined || checkout.workspaceId !== workspace.id) {
        return Result.fail(d.notFound("review checkout", checkoutId));
      }

      if (checkout.head === null) {
        return Result.fail(d.reject("the Review Checkout isn't checked out yet"));
      }

      return Result.succeed({ cwd: checkout.path, worktreeId: null });
    },
  });

const spawnLink = (action: SubagentDispatch | undefined) =>
  action !== undefined && "start" in action ? action.start : undefined;

const startPlacement = (d: Deciding, workspace: Workspace, placement: SessionPlacement) => {
  const parentId = spawnLink(d.ctx.subagentAction)?.parentSessionId;
  const parent = parentId === undefined ? undefined : d.model.sessions.get(parentId)?.session;

  return parent !== undefined && Predicate.isTagged(placement, "InPlace")
    ? Result.succeed({ cwd: parent.cwd, worktreeId: parent.worktreeId })
    : place(d, workspace, placement);
};

const startSession = (d: Deciding, command: CommandOf<"StartSession">): Decision => {
  const subagent = spawnLink(d.ctx.subagentAction);

  if (d.ctx.agentSessionId !== undefined && subagent === undefined) {
    const refusal = startBudgetRefusal(d.model, d.ctx.agentSessionId);

    if (refusal !== null) return d.reject(refusal);
  }

  if (d.model.sessions.has(command.sessionId)) {
    return d.reject(`session ${command.sessionId} already exists`);
  }

  if (!isKnownHarness(command.harness)) return d.reject(unknownHarness(command.harness));
  const workspace = d.model.workspaces.get(command.workspaceId);

  if (workspace === undefined) return d.notFound("workspace", command.workspaceId);

  const placed = startPlacement(d, workspace, command.placement);

  if (Result.isFailure(placed)) return placed.failure;

  const pick = sessionPick(command.harness, command.model, command.daybreak);

  if (Result.isFailure(pick)) return d.reject(pick.failure);

  const fields: ConstructorParameters<typeof AgentSession>[0] = {
    starter:
      d.ctx.agentSessionId !== undefined
        ? Starter.cases.AgentSession.make({ sessionId: d.ctx.agentSessionId })
        : Predicate.isTagged(d.ctx.actor, "Extension")
          ? Starter.cases.Extension.make({ pairingId: d.ctx.actor.pairingId })
          : (d.ctx.starter ?? Starter.cases.User.make({})),
    id: command.sessionId,
    workspaceId: workspace.id,
    harness: command.harness,
    title: subagent?.name ?? titleFromPrompt(command.prompt),
    cwd: placed.success.cwd,
    worktreeId: placed.success.worktreeId,
    state: "starting",
    permissionMode: command.permissionMode,
    ...pick.success,
    effort: command.effort,
    serviceTier: command.harness === "codex" ? (command.serviceTier ?? null) : null,
    celestial: pickCelestial(d.model.sessions.values(), {
      id: command.sessionId,
      workspaceId: workspace.id,
    }),
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    origin: command.origin ?? null,
    reviewSubject: command.reviewSubject ?? null,
    createdAt: d.ctx.now,
    updatedAt: d.ctx.now,
  };

  const session = new AgentSession(subagent === undefined ? fields : { ...fields, subagent });

  return d.lifecycle(undefined, {
    type: "session.start",
    session,
    turn: d.newTurn(session, command.prompt),
    modeRefusal: d.ctx.modeRefusal ?? null,
  });
};

const forkSession = (d: Deciding, command: CommandOf<"ForkSession">): Decision => {
  if (d.model.sessions.has(command.sessionId)) {
    return d.reject(`session ${command.sessionId} already exists`);
  }

  if (!isKnownHarness(command.harness)) return d.reject(unknownHarness(command.harness));

  return d.withSession(command.fromSessionId, (parent) => {
    const turn =
      parent.turns.find((t) => t.id === command.fromTurnId) ??
      (d.ctx.namedTurn?.id === command.fromTurnId ? d.ctx.namedTurn : undefined);

    if (turn === undefined) return d.notFound("turn", command.fromTurnId);

    if (turn.status === "working") return d.reject("the Turn is still in flight");
    const modeRefusal = d.ctx.forkRefusedModes?.[parent.session.permissionMode];

    if (modeRefusal !== undefined) return d.reject(modeRefusal);
    // Its own Worktree at the Turn's after-checkpoint, or the parent's directory.
    // See docs/adr/0005-a-fork-gets-its-own-worktree.md.
    const workspace = d.model.workspaces.get(parent.session.workspaceId);
    let cwd = parent.session.cwd;
    let worktreeId = parent.session.worktreeId;

    if (workspace?.isGitRepo === true && turn.checkpointAfter !== null) {
      cwd = join(workspace.worktreeRoot, forkBranch(command.sessionId));
      worktreeId = worktreeIdFor(cwd);

      if (d.model.worktrees.has(worktreeId)) return d.reject(`a Worktree already exists at ${cwd}`);
    }

    const pick = forkPick(parent.session, command);

    if (Result.isFailure(pick)) return d.reject(pick.failure);

    const session = new AgentSession({
      id: command.sessionId,
      workspaceId: parent.session.workspaceId,
      harness: command.harness,
      title: `Fork of ${parent.session.title}`,
      cwd,
      worktreeId,
      state: "dormant",
      permissionMode: parent.session.permissionMode,
      // The Model the Fork asks for, else the parent's for the same Harness.
      ...pick.success,
      celestial: pickCelestial(d.model.sessions.values(), {
        id: command.sessionId,
        workspaceId: parent.session.workspaceId,
      }),
      parentSessionId: parent.session.id,
      forkedFromTurnId: turn.id,
      harnessCursor: null,
      turnCount: 0,
      contextUsage: null,
      lastError: null,
      createdAt: d.ctx.now,
      updatedAt: d.ctx.now,
    });

    return d.lifecycle(undefined, { type: "session.fork", session });
  });
};

const unknownHarness = (kind: string) => `${kind} is not a Harness this Daemon drives`;

const setModel = (d: Deciding, command: CommandOf<"SetModel">): Decision =>
  d.withSession(command.sessionId, (record) => {
    if (command.serviceTier != null && record.session.harness !== "codex")
      return d.reject("Fast mode is only available for Codex");

    if (command.model !== null && command.model.trim() === "")
      return d.reject("a Model cannot be empty");

    const pick = sessionPick(
      record.session.harness,
      command.model,
      command.daybreak ?? record.session.daybreak
    );

    if (Result.isFailure(pick)) return d.reject(pick.failure);

    return d.lifecycle(record, {
      type: "model.set",
      ...pick.success,
      daybreakRefusal: pick.success.daybreak
        ? (d.ctx.daybreakCheck ?? { refusal: DAYBREAK_UNAVAILABLE_ON_MODEL }).refusal
        : null,
      effort: command.effort,
      serviceTier: command.serviceTier ?? record.session.serviceTier,
      canSwitchModel: d.ctx.canSwitchModel,
    });
  });

const renameSession = (d: Deciding, command: CommandOf<"RenameSession">): Decision =>
  d.withSession(command.sessionId, () => {
    const title = command.title.trim();

    if (title === "") return d.reject("a title cannot be empty");

    return d.ok(DomainEvent.cases.SessionRenamed.make({ sessionId: command.sessionId, title }));
  });

/** Pins at the current time, or unpins; asking for what's already so commits nothing. */
const pinSession = (d: Deciding, command: CommandOf<"PinSession">): Decision =>
  d.withSession(command.sessionId, (record) => {
    if (command.pinned === (record.session.pinnedAt != null)) return d.ok();

    return d.ok(
      DomainEvent.cases.SessionPinned.make({
        sessionId: command.sessionId,
        pinnedAt: command.pinned ? d.ctx.now : null,
      })
    );
  });

/** A session preference, not lifecycle: the reset itself goes through the machine as a Continue. */
const setResumeAtReset = (d: Deciding, command: CommandOf<"SetResumeAtReset">): Decision =>
  d.withSession(command.sessionId, (record) => {
    if (record.session.state === "archived") return d.reject("the session is Archived");

    if (command.resumeAtReset === record.session.resumeAtReset) return d.ok();

    return d.ok(
      DomainEvent.cases.SessionResumeAtResetChanged.make({
        sessionId: command.sessionId,
        resumeAtReset: command.resumeAtReset,
      })
    );
  });

/** Clears Unseen (ADR 0140); seeing a session that is already seen commits nothing. */
const markSessionSeen = (d: Deciding, command: CommandOf<"MarkSessionSeen">): Decision =>
  d.withSession(command.sessionId, (record) =>
    record.unseenSince === undefined
      ? d.ok()
      : d.ok(
          DomainEvent.cases.SessionSeenChanged.make({
            sessionId: command.sessionId,
            unseenSince: null,
          })
        )
  );

/** A new Turn with the last Turn's prompt and attachments (or its shell command); the machine checks that it Failed. */
const retry = (d: Deciding, command: CommandOf<"Retry">): Decision =>
  d.withSession(command.sessionId, (record) => {
    const last = lastTurn(record);

    if (last === undefined) return d.reject("there is no Failed Turn to retry");

    const turn = patchTurn(d.newTurn(record.session, last.prompt, last.attachments), {
      shellCommand: last.shellCommand,
    });

    return d.lifecycle(record, { type: "turn.retry", turn });
  });

/**
 * The user's shell command, as a new Turn whose prompt reads `! <command>`: accepted where
 * `SendTurn` starts a Turn, never into a Turn in flight (not even the Harness's own).
 */
const runShellCommand = (d: Deciding, command: CommandOf<"RunShellCommand">): Decision =>
  d.withSession(command.sessionId, (record) => {
    const shell = command.command.trim();

    if (d.ctx.canRunShellCommand !== true)
      return d.reject(`${record.session.harness} can't run shell commands`);

    if (shell === "") return d.reject("the command is empty");

    if (workingTurn(record) !== undefined)
      return d.reject("the session is working; wait for the Turn to end");

    const turn = patchTurn(d.newTurn(record.session, `! ${shell}`, []), { shellCommand: shell });

    return d.lifecycle(record, { type: "turn.send", turn });
  });

/** What a Turn sends the Harness to compact its context window (Claude Code's and Codex's command). */
export const COMPACT_PROMPT = "/compact";

/**
 * Idle compaction's Turn: `/compact`, marked `idleCompaction`. Only an Idle or Dormant session
 * with nothing in flight or pending; anything else means the user came back first.
 */
const compactSession = (d: Deciding, command: CommandOf<"CompactSession">): Decision =>
  d.withSession(command.sessionId, (record) => {
    const { state } = record.session;

    if (d.ctx.canCompact !== true) return d.reject(`${record.session.harness} can't compact`);

    if (state !== "idle" && state !== "dormant") return d.reject(`the session is ${state}`);

    if (workingTurn(record) !== undefined || record.pending.size > 0)
      return d.reject("the session is working; wait for the Turn to end");

    const turn = patchTurn(d.newTurn(record.session, COMPACT_PROMPT, []), {
      idleCompaction: true,
    });

    return d.lifecycle(record, { type: "turn.send", turn });
  });

/** A lifecycle command of an existing session: the machine input it stands for. */
const onSession = (d: Deciding, sessionId: SessionId, input: SessionInput): Decision =>
  d.withSession(sessionId, (record) => d.lifecycle(record, input));

const agentNotGranted = (model: ReadModel, command: Command, ctx: DecideContext) => {
  const confined =
    ctx.agentSessionId === undefined || ctx.pairConfinement === undefined
      ? null
      : pairConfinementRefusal(model, ctx.agentSessionId, command, ctx.pairConfinement);

  if (confined !== null) return confined;

  const reason =
    subagentCreationRefusal(model, ctx.agentSessionId, command) ??
    remoteAgentRefusal(model, command, ctx.actor, ctx.starter);

  return reason === null
    ? null
    : new NotGranted({ what: `dispatch:${command._tag}`, needed: null, reason });
};

/** Whether a sent Turn's sender holds `approve`: a Teammate's from their Share, never by default. */
const sendsWithApprove = (ctx: DecideContext): boolean => {
  const granted = ctx.extensionGrant?.includes("approve");

  if (Predicate.isTagged(ctx.actor, "Teammate")) return ctx.teammateApproves ?? granted ?? false;

  return granted ?? true;
};

const sendTurn = (d: Deciding, c: CommandOf<"SendTurn">): Decision =>
  d.withSession(c.sessionId, (record) => {
    const { ctx } = d;
    const subagent = record.session.subagent !== undefined;

    if (
      subagent &&
      ctx.subagentAction === undefined &&
      (ctx.agentSessionId !== undefined ||
        (!Predicate.isTagged(ctx.actor, "Client") &&
          !Predicate.isTagged(ctx.actor, "LinkedDevice") &&
          !Predicate.isTagged(ctx.actor, "Schedule")))
    )
      return d.reject(
        "Only the user or the parent through subagent send can message this Polaris Subagent."
      );

    return d.lifecycle(record, {
      type: "turn.send",
      turn: d.newTurn(record.session, c.prompt),
      queue: ctx.shared === true || subagent,
      queueRequested: c.queue === true,
      approves: sendsWithApprove(ctx),
    });
  });

export const decide = (model: ReadModel, command: Command, ctx: DecideContext): Decision => {
  const mode =
    "sessionId" in command
      ? (model.sessions.get(command.sessionId)?.session.permissionMode ?? null)
      : null;

  const refusal =
    decideTurnAccess(ctx.extensionGrant ?? null, command, mode) ??
    (Predicate.isTagged(ctx.actor, "Teammate") ? teammateCommandRefusal(command) : null) ??
    agentNotGranted(model, command, ctx);

  if (refusal !== null) return Effect.fail(refusal);
  const d = deciding(model, ctx);

  const subagentRefusal =
    ctx.subagentAction === undefined
      ? null
      : subagentActionRefusal(
          model,
          ctx.agentSessionId,
          command,
          ctx.subagentAction,
          ctx.subagentPairing
        );

  if (subagentRefusal !== null) return d.reject(subagentRefusal);
  const reserved = asideCommandRefusal(command);

  // `/btw` is an Aside, never a Turn (ADR 0125): refused before any session rule applies.
  if (reserved !== null) return d.reject(reserved);

  return Command.match<Decision>(command, {
    RegisterWorkspace: (c) => registerWorkspace(d, c),
    SetWorktreeSetup: (c) => {
      const workspace = d.model.workspaces.get(c.workspaceId);

      if (workspace === undefined) return d.notFound("workspace", c.workspaceId);

      return d.ok(
        DomainEvent.cases.WorkspaceUpdated.make({
          workspace: new Workspace({
            id: workspace.id,
            path: workspace.path,
            name: workspace.name,
            isGitRepo: workspace.isGitRepo,
            worktreeRoot: workspace.worktreeRoot,
            sessionGrant: workspace.sessionGrant,
            hidden: workspace.hidden,
            registeredAt: workspace.registeredAt,
            missing: workspace.missing,
            worktreeSetup: c.setup,
          }),
        })
      );
    },
    SetWorkspaceHidden: (c) => setWorkspaceHidden(d, c),
    RemoveWorkspace: (c) => removeWorkspace(d, c),
    StartSession: (c) => startSession(d, c),
    SendTurn: (c) => sendTurn(d, c),
    CancelQueuedTurn: (c) =>
      onSession(d, c.sessionId, { type: "queue.cancel", turnId: c.turnId, actor: ctx.actor }),
    EditQueuedTurn: (c) =>
      onSession(d, c.sessionId, {
        type: "queue.edit",
        turnId: c.turnId,
        prompt: c.prompt,
        actor: ctx.actor,
      }),
    // The head starts as its own sender's Turn: the one who resumed is not stamped on it.
    ResumeQueue: (c) =>
      d.withSession(c.sessionId, (record) => {
        const refusal = subagentTurnRefusal(model, record);

        if (refusal !== null) return d.reject(refusal);

        const decision = decideSession(record, {
          type: "queue.resume",
          barred: ctx.barred ?? [],
          at: ctx.now,
        });

        return decision.rejection === null
          ? d.ok(...decision.events)
          : d.reject(decision.rejection);
      }),
    RunShellCommand: (c) => runShellCommand(d, c),
    CompactSession: (c) => compactSession(d, c),
    Continue: (c) => onSession(d, c.sessionId, { type: "turn.continue" }),
    Retry: (c) => retry(d, c),
    Steer: (c) =>
      onSession(d, c.sessionId, {
        type: "turn.steer",
        canSteer: ctx.canSteer,
        takesAttachments: (c.attachments ?? []).length === 0 || ctx.canSteerAttachments === true,
      }),
    RecallSteer: (c) => onSession(d, c.sessionId, { type: "turn.recall" }),
    Interrupt: (c) =>
      onSession(d, c.sessionId, { type: "turn.interrupt", at: ctx.now, ...stopScope(c) }),
    StopBackgroundTasks: (c) =>
      onSession(d, c.sessionId, {
        type: "background.stop",
        taskIds: c.taskIds,
        canStop: ctx.canStopBackground,
      }),
    StopSubagent: (c) =>
      onSession(d, c.sessionId, {
        type: "subagent.stop",
        subagentId: c.subagentId,
        canStop: ctx.canStopSubagent === true,
      }),
    BackgroundCommand: (c) =>
      onSession(d, c.sessionId, {
        type: "command.background",
        itemId: c.itemId,
        canBackground: ctx.canBackgroundCommand,
        running: ctx.runningCommands,
      }),
    RespondToApproval: (c) =>
      Predicate.isTagged(c.decision, "Provided")
        ? d.reject("send a secret with secret.provide")
        : onSession(d, c.sessionId, {
            type: "approval.respond",
            requestId: c.requestId,
            decision: c.decision,
            // A Client that can't decode the Teammate Actor still shows who answered.
            resolvedBy: Predicate.isTagged(ctx.actor, "Teammate")
              ? ctx.actor.name
              : ctx.deviceLabel,
            actor: ctx.actor,
          }),
    RenameSession: (c) => renameSession(d, c),
    PinSession: (c) => pinSession(d, c),
    MarkSessionSeen: (c) => markSessionSeen(d, c),
    SetResumeAtReset: (c) => setResumeAtReset(d, c),
    SetPermissionMode: (c) =>
      setPermissionMode(d, c.sessionId, {
        type: "permissionMode.set",
        permissionMode: c.permissionMode,
        modeRefusal: ctx.modeRefusal ?? null,
        argvMode: ctx.argvMode ?? null,
        at: ctx.now,
      }),
    SetSessionStartLimit: (c) =>
      d.withSession(c.sessionId, () => {
        const refusal = startLimitRefusal(model, c.sessionId, c.limit);

        return refusal === null
          ? d.ok(
              DomainEvent.cases.SessionStartLimitChanged.make({
                sessionId: c.sessionId,
                limit: c.limit,
              })
            )
          : d.reject(refusal);
      }),
    SetModel: (c) => setModel(d, c),
    ForkSession: (c) => forkSession(d, c),
    ArchiveSession: (c) =>
      onSession(d, c.sessionId, { type: "session.archive", at: ctx.now }).pipe(
        Effect.map((events) => [...events, ...endChildWork(model, c.sessionId, ctx.now)])
      ),
    UnarchiveSession: (c) => unarchiveAtCappedMode(d, c.sessionId),
    OpenInTerminal: (c) =>
      d.withSession(c.sessionId, (record) =>
        record.session.subagent === undefined
          ? d.lifecycle(record, { type: "terminal.open" })
          : d.reject(
              "A Polaris Subagent can't run in a terminal outside its parent's permission mode."
            )
      ),
    ReturnFromTerminal: (c) => onSession(d, c.sessionId, { type: "terminal.return" }),
    ...reviewDeciders(d),
    ...commentDeciders(d),
  });
};
