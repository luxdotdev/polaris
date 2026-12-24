/**
 * Reactors: what the engine does after a command commits (and after its ack):
 * open Harnesses and hand them Turns, create or remove Worktrees, prune
 * checkpoints, hand sessions to and from the terminal.
 */
import {
  type Attachment,
  type ApprovalDecision,
  type ApprovalRequest,
  Command,
  type CommandId,
  DomainEvent,
  type EventEnvelope,
  harnessTriggered,
  type NotFound,
  type SessionId,
  type Turn,
  type WorkspaceId,
} from "@polaris/protocol";
import { Context, Effect, Inspectable, Layer, Predicate, Option } from "effect";
import { DataSources, DataQueries } from "../data/services.ts";
import { SchemaSnapshots } from "../data/schemaSnapshotService.ts";
import { watchOutsideCommands } from "../data/outsideSubscriber.ts";
import { revertAfterAccept } from "../accept/reactor.ts";
import { sessionRestartNote } from "../constellation/restartNote.ts";
import type { HarnessError, HarnessRestart } from "../harness/HarnessDriver.ts";
import type { ServiceError } from "../services.ts";
import type { CommitResult } from "../store/EventStore.ts";
import { type ReadModel, type SessionRecord, workingTurn } from "../store/model.ts";
import { CONTINUE_PROMPT } from "./decider.ts";
import { CheckpointPruning } from "./pruning.ts";
import { daemonOwned, isComputerUseApproval } from "./session.approvals.ts";
import { ReviewCheckouts } from "./reviewCheckouts.ts";
import { DEFAULT_INTERRUPT_GRACE, EngineRuntime, type LiveHarness } from "./runtime.ts";
import { SecretRequests } from "./secretRequests.ts";
import { isUserDecision } from "./userDecisions.ts";
import { noHarness, recordRefusedSteer } from "./steerRefusal.ts";
import { nothingMovedReason, recordBackgroundFailure, refusedReason } from "./backgroundFailure.ts";
import { Supervisor } from "./supervisor.ts";
import { applySubagentMode } from "./supervisor.turns.ts";
import { TerminalHandoff } from "./terminal.ts";
import { Worktrees } from "./worktrees.ts";
import { refreshWorkspacePresence } from "../workspaces/presence.ts";
import { recoverSession } from "./recovery.constellation.ts";
import { capPermission } from "./sessionGrantPolicy.ts";
import { stopChildBackground } from "../subagents/spawn/lifetime.ts";

export type Reaction = Effect.Effect<void, ServiceError | HarnessError | NotFound>;

/** A command that committed, and the model it was decided against. */
export interface Committed {
  readonly commandId: CommandId;
  readonly command: Command;
  readonly result: Extract<CommitResult, { _tag: "Committed" }>;
  readonly before: ReadModel;
  readonly attachments?: ReadonlyArray<Attachment>;
}

type CommandOf<Tag extends Command["_tag"]> = Extract<Command, { _tag: Tag }>;

const turnFrom = (envelopes: ReadonlyArray<EventEnvelope>): Turn | undefined => {
  for (const envelope of envelopes) {
    if (Predicate.isTagged(envelope.event, "TurnStarted")) return envelope.event.turn;
  }

  return undefined;
};

const make = Effect.gen(function* () {
  const rt = yield* EngineRuntime;
  const supervisor = yield* Supervisor;
  const terminal = yield* TerminalHandoff;
  const worktrees = yield* Worktrees;
  const pruning = yield* CheckpointPruning;
  const checkouts = yield* ReviewCheckouts;
  const secrets = yield* SecretRequests;
  const { live } = rt;
  const sources = yield* Effect.serviceOption(DataSources);
  const queries = yield* Effect.serviceOption(DataQueries);
  const snapshots = yield* Effect.serviceOption(SchemaSnapshots);

  if (Option.isSome(sources) && Option.isSome(queries)) {
    yield* watchOutsideCommands(rt.store, sources.value, queries.value).pipe(Effect.forkScoped);
  }

  const runStartedTurn = (
    sessionId: SessionId,
    envelopes: ReadonlyArray<EventEnvelope>,
    /** The shell command as typed, when the recorded Turn has a live secret redacted in it. */
    typed?: string
  ) => {
    const turn = turnFrom(envelopes);

    return turn === undefined
      ? Effect.void
      : supervisor.runTurn({
          sessionId,
          turnId: turn.id,
          prompt: turn.prompt,
          attachments: turn.attachments,
          shellCommand: typed ?? turn.shellCommand,
        });
  };

  const registerWorkspace = ({ result }: Committed) =>
    Effect.gen(function* () {
      const workspace = result.envelopes
        .map((e) => e.event)
        .find(DomainEvent.isAnyOf(["WorkspaceRegistered"]))?.workspace;

      if (workspace === undefined || !workspace.isGitRepo) return;
      yield* worktrees.detectExisting(workspace);
    });

  /** A user action in a Workspace marked missing looks again, so a returned folder recovers now. */
  const recheckMissing = (workspaceId: WorkspaceId, model: ReadModel) => {
    const workspace = model.workspaces.get(workspaceId);

    return workspace?.missing === true
      ? Effect.asVoid(refreshWorkspacePresence(rt.store, [workspace]))
      : Effect.void;
  };

  const startSession = (command: CommandOf<"StartSession">, { result }: Committed) =>
    Effect.gen(function* () {
      const record = result.model.sessions.get(command.sessionId);
      const workspace = result.model.workspaces.get(command.workspaceId);
      const turn = turnFrom(result.envelopes);

      if (record === undefined || workspace === undefined || turn === undefined) return;
      yield* recheckMissing(command.workspaceId, result.model);

      if (Predicate.isTagged(command.placement, "NewWorktree")) {
        const created = yield* worktrees.create(
          command.sessionId,
          workspace,
          {
            path: record.session.cwd,
            branch: command.placement.branch.trim(),
            baseRef: command.placement.baseRef,
          },
          record.session.subagent?.parentSessionId
        );

        if (!created) return;
      }

      yield* supervisor.runTurn({
        sessionId: command.sessionId,
        turnId: turn.id,
        prompt: turn.prompt,
        attachments: turn.attachments,
        fresh: true,
      });
    }).pipe(
      // A crash while starting must not leave the session Starting: it Fails, saying why.
      Effect.catchDefect((defect) =>
        rt.failSession(
          command.sessionId,
          `The session couldn't start: ${
            defect instanceof Error ? defect.message : Inspectable.toStringUnknown(defect)
          }`
        )
      )
    );

  /** Continue resumes the same Turn; after a restart it names the background work that was lost. */
  const continueTurn = (sessionId: SessionId, { result }: Committed) =>
    Effect.gen(function* () {
      const turn = turnFrom(result.envelopes);

      if (turn === undefined) return;
      // Read as of just before this commit: its TurnStarted would clear the note.
      const before = result.envelopes[0]!.sequence - 1;

      const replayReport =
        Predicate.isTagged(turn.trigger, "SubagentsReported") &&
        !(yield* rt.store.subagentReports.hasHarnessOutput(turn.id, before));

      const note = yield* sessionRestartNote(rt.store, sessionId, before);
      const prompt = replayReport ? turn.prompt : CONTINUE_PROMPT;
      yield* supervisor.runTurn({
        sessionId,
        turnId: turn.id,
        prompt: note === null ? prompt : `${prompt}\n\n${note}`,
        attachments: [],
      });
    });

  const recoverPeer = (
    id: SessionId,
    other: LiveHarness,
    owner: HarnessRestart["owner"],
    at: string
  ) =>
    rt
      .serially(id)(
        Effect.gen(function* () {
          const stillOwned = () =>
            live.get(id) === other && other.session.restartServer?.()?.owner === owner;

          const resume = Effect.sync(() => {
            other.stopping = false;
          });

          yield* recoverSession(rt, id, "restart", at, "harness-restart", stillOwned).pipe(
            Effect.onError(() => resume)
          );
          yield* stillOwned() ? rt.stopHarness(id) : resume;
        })
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`stopping ${id} with its Harness server failed`, cause)
        ),
        Effect.forkIn(rt.engineScope)
      );

  /**
   * `Interrupt { force }` on a Turn that didn't stop: restart its Harness server, then end the
   * Turn. Every other session on that server loses its Harness too, as a deliberate stop.
   */
  const forceStop = (sessionId: SessionId, entry: LiveHarness, turn: Turn) =>
    Effect.gen(function* () {
      const requestedAt = turn.interruptRequestedAt;

      if (requestedAt == null || turn.interruptUnconfirmedAt == null || entry.stopping) return;

      // The command is already acknowledged, so the Turn says the server is still up.
      const failed = Effect.flatMap(rt.now, (at) =>
        rt.signal(sessionId, { type: "turn.forceStopFailed", turnId: turn.id, requestedAt, at })
      );

      const restart = entry.session.restartServer?.();

      if (restart === undefined) return yield* failed;

      const others = [...live].filter(
        ([id, e]) =>
          id !== sessionId &&
          e.driver === entry.driver &&
          e.session.restartServer?.()?.owner === restart.owner &&
          !e.stopping
      );

      // Their streams end with the server: that is this Stop, not each Harness exiting.
      const stopped = [entry, ...others.map(([, other]) => other)];

      for (const each of stopped) each.stopping = true;

      const restore = Effect.sync(() => {
        for (const each of stopped) each.stopping = false;
      });

      const confirmed = yield* restart.stop.pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logError(`restarting ${sessionId}'s Harness server failed`, error),
            false
          )
        ),
        Effect.onError(() => restore)
      );

      if (confirmed !== true) return yield* Effect.andThen(restore, failed);

      const at = yield* rt.now;

      for (const [id, other] of others) yield* recoverPeer(id, other, restart.owner, at);
      yield* rt.detachedOwners.confirm(entry.driver, restart.owner);

      if (live.get(sessionId) === entry && entry.session.restartServer?.()?.owner === restart.owner)
        yield* rt.signal(sessionId, {
          type: "turn.interruptExpired",
          turnId: turn.id,
          requestedAt,
          stopped: true,
          at,
        });
      else entry.stopping = false;
    }).pipe(Effect.uninterruptible);

  const interrupt = (
    sessionId: SessionId,
    force: boolean,
    request: Pick<Extract<DomainEvent, { _tag: "InterruptRequested" }>, "turnId" | "requestedAt">
  ) =>
    Effect.gen(function* () {
      const record = (yield* rt.store.model).sessions.get(sessionId);
      const turn = record === undefined ? undefined : workingTurn(record);

      if (turn?.id !== request.turnId || turn.interruptRequestedAt !== request.requestedAt) return;

      // A shell command still running (or not yet read) is the Turn's to stop.
      const shell = rt.shellJobs.get(sessionId);

      if (shell !== undefined) return shell.interrupt();
      const entry = live.get(sessionId);

      if (entry === undefined) {
        // No Harness is running the Turn; end it here.
        yield* rt.signal(sessionId, { type: "turn.interruptUnattended", at: yield* rt.now });

        return;
      }

      if (force) return yield* forceStop(sessionId, entry, turn);

      const grace = rt.config.interruptGrace ?? DEFAULT_INTERRUPT_GRACE;

      // The grace starts when the Harness is asked, once per Stop: not again for one that ran out.
      if (turn.interruptUnconfirmedAt == null)
        yield* rt.interruptDeadline({ sessionId, ...request });
      // A call that hangs must not keep the session's lock.
      yield* entry.session.interrupt.pipe(Effect.timeoutOption(grace));
    });

  const recordedStop = (committed: Committed, sessionId: SessionId) => {
    for (const { event } of committed.result.envelopes)
      if (DomainEvent.guards.InterruptRequested(event) && event.sessionId === sessionId)
        return event;
  };

  const stopChild = Effect.fnUntraced(function* (child: SessionRecord) {
    const id = child.session.id;
    const latest = (yield* rt.store.model).sessions.get(id);

    if (latest === undefined) return false;
    const turn = workingTurn(latest);

    const request =
      turn?.interruptRequestedAt == null
        ? undefined
        : { turnId: turn.id, requestedAt: turn.interruptRequestedAt };

    if (request !== undefined)
      yield* interrupt(id, false, request).pipe(
        Effect.catchTag("HarnessError", (error) =>
          Effect.logWarning(`Interrupting Polaris Subagent ${id} failed`, error)
        )
      );

    const stopped = yield* stopChildBackground(rt, id);

    if (!stopped)
      yield* Effect.logWarning(`Native work stop for Polaris Subagent ${id} is unconfirmed`);

    return stopped;
  });

  const changeSubagentMode = (committed: Committed, id: SessionId) =>
    Effect.gen(function* () {
      const before = committed.before.sessions.get(id)?.session.permissionMode;
      const child = committed.result.model.sessions.get(id);

      if (
        before !== undefined &&
        child !== undefined &&
        capPermission(before, child.session.permissionMode) !== before
      ) {
        yield* stopChild(child);
      }

      const entry = live.get(id);
      const record = (yield* rt.store.model).sessions.get(id);

      if (entry === undefined || record === undefined) return;
      // Idle shutdown runs through the machine; keep the attachment if work is unconfirmed.
      yield* applySubagentMode(entry, record.session.permissionMode).pipe(
        Effect.catchTag("HarnessError", (error) =>
          Effect.logWarning(`Applying the permission mode to Polaris Subagent ${id} failed`, error)
        )
      );
    });

  const changePermissionModes = (command: CommandOf<"SetPermissionMode">, committed: Committed) => {
    const { sessionId } = command;

    if (committed.before.sessions.get(sessionId)?.session.subagent !== undefined)
      return changeSubagentMode(committed, sessionId);

    const children = committed.result.envelopes.flatMap(({ event }) =>
      DomainEvent.guards.SessionPermissionModeChanged(event) && event.sessionId !== sessionId
        ? [event.sessionId]
        : []
    );

    const parent = Effect.gen(function* () {
      yield* live.get(sessionId)?.session.setPermissionMode(command.permissionMode) ?? Effect.void;
      const request = recordedStop(committed, sessionId);

      if (request !== undefined) yield* interrupt(sessionId, false, request);
    });

    if (children.length === 0) return parent;

    return Effect.forEach(
      children,
      (id) =>
        rt
          .serially(id)(changeSubagentMode(committed, id))
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(`Changing Polaris Subagent ${id}'s mode failed`, cause)
            ),
            Effect.forkIn(rt.engineScope)
          ),
      { discard: true }
    ).pipe(Effect.andThen(parent));
  };

  const repeatStop = (committed: Committed, sessionId: SessionId) => {
    const record = committed.before.sessions.get(sessionId);
    const turn = record === undefined ? undefined : workingTurn(record);

    return turn?.interruptRequestedAt == null
      ? undefined
      : { turnId: turn.id, requestedAt: turn.interruptRequestedAt };
  };

  /** The live Harness stops the tasks; its next `BackgroundTasksChanged` drops them. */
  const stopBackground = (sessionId: SessionId, taskIds: ReadonlyArray<string> | null) =>
    Effect.gen(function* () {
      const entry = live.get(sessionId);
      const record = (yield* rt.store.model).sessions.get(sessionId);

      if (entry?.session.stopBackground === undefined || record === undefined) return;
      const ids = taskIds ?? record.session.backgroundTasks.map((task) => task.id);
      yield* entry.session.stopBackground(ids);
    });

  /** Claude Code ends the command's tool call at once, and reports it as a background task. */
  const backgroundCommand = (sessionId: SessionId, itemId: string | null) =>
    Effect.gen(function* () {
      const session = live.get(sessionId)?.session;

      if (session?.backgroundCommand === undefined) return;
      const moved = yield* session.backgroundCommand(itemId);

      if (!moved) yield* recordBackgroundFailure(rt, sessionId, itemId, nothingMovedReason(itemId));
    }).pipe(
      Effect.catchTag("HarnessError", (error) =>
        recordBackgroundFailure(rt, sessionId, itemId, refusedReason(error))
      )
    );

  const respond = (
    sessionId: SessionId,
    requestId: ApprovalRequest["id"],
    decision: ApprovalDecision
  ) =>
    Effect.gen(function* () {
      // Polaris opened it, not the Harness: its waiting `request_secret` reads the answer.
      if (secrets.owns(requestId) || isUserDecision(requestId)) return;
      const entry = live.get(sessionId);

      if (entry === undefined) {
        return yield* Effect.logWarning(
          `no running Harness for ${sessionId} to answer ${requestId}`
        );
      }

      const exact = entry.exactAnswers.get(requestId);
      yield* entry.session.respond(requestId, exact?.(decision) ?? decision);
      entry.exactAnswers.delete(requestId);
    });

  const archive = (command: CommandOf<"ArchiveSession">) =>
    Effect.gen(function* () {
      const { sessionId } = command;

      if (Option.isSome(snapshots)) yield* snapshots.value.remove(sessionId).pipe(Effect.ignore);

      yield* rt.cancelIdle(sessionId);
      yield* rt.stopHarness(sessionId);
      yield* terminal.stopFollower(sessionId, false);
      rt.terminalLaunch.delete(sessionId);
      yield* secrets.files.forget(sessionId);
      const model = yield* rt.store.model;
      yield* worktrees.removeArchived(sessionId, model, command.deleteMergedBranch);
      const record = model.sessions.get(sessionId);
      const workspace = record && model.workspaces.get(record.session.workspaceId);

      if (record !== undefined && workspace?.isGitRepo) {
        yield* pruning.onArchived(record, workspace, model);
      }

      yield* rt.attachmentStore.onSessionArchived(sessionId);
    });

  const removeWorkspace = (command: CommandOf<"RemoveWorkspace">, { before }: Committed) =>
    Effect.suspend(() => {
      // The removal purged the Workspace and its sessions, so look them up in the model before it.
      const workspace = before.workspaces.get(command.workspaceId);

      const dataCleanup = Option.isSome(snapshots)
        ? Effect.forEach(
            [...before.sessions.values()].filter(
              (x) => x.session.workspaceId === command.workspaceId
            ),
            (x) => snapshots.value.remove(x.session.id).pipe(Effect.ignore),
            { discard: true }
          )
        : Effect.void;

      const staged = Effect.all(
        [rt.attachmentStore.onWorkspaceRemoved(command.workspaceId), dataCleanup],
        { discard: true }
      );

      // The removal decision already required native work to stop; now drop any idle attachments.
      const stopChildren = Effect.forEach(
        [...before.sessions.values()].flatMap(({ session }) =>
          session.workspaceId === command.workspaceId && session.subagent !== undefined
            ? [session.id]
            : []
        ),
        (id) => rt.serially(id)(Effect.andThen(rt.cancelIdle(id), rt.stopHarness(id))),
        { discard: true }
      );

      if (workspace === undefined || !workspace.isGitRepo)
        return Effect.all([staged, stopChildren], { discard: true });

      const sessionIds = [...before.sessions.values()].flatMap((record) =>
        record.session.workspaceId === workspace.id ? [record.session.id] : []
      );

      return Effect.all(
        [
          pruning.onWorkspaceRemoved(workspace, sessionIds),
          checkouts.workspaceRemoved(workspace),
          staged,
          stopChildren,
        ],
        { discard: true }
      );
    });

  /** Run the reactor for a command that committed. */
  const react = (committed: Committed): Reaction =>
    Command.match<Reaction>(committed.command, {
      RegisterWorkspace: () => registerWorkspace(committed),
      StartSession: (command) => startSession(command, committed),
      SendTurn: (command) => {
        const { envelopes } = committed.result;

        if (envelopes.some(({ event }) => DomainEvent.guards.TurnQueued(event))) return Effect.void;
        const record = committed.before.sessions.get(command.sessionId);

        const autonomous = record?.turns.find(
          (turn) => turn.status === "working" && harnessTriggered(turn.trigger)
        );

        return autonomous === undefined
          ? runStartedTurn(command.sessionId, envelopes)
          : supervisor.runTurn({
              sessionId: command.sessionId,
              turnId: autonomous.id,
              prompt: command.prompt,
              attachments: committed.attachments ?? [],
              steerExisting: true,
            });
      },
      // A queued Turn runs when the machine starts it (`runQueuedTurn`, supervisor.ts).
      CancelQueuedTurn: () => Effect.void,
      EditQueuedTurn: () => Effect.void,
      ResumeQueue: (command) => runStartedTurn(command.sessionId, committed.result.envelopes),
      Continue: (command) => continueTurn(command.sessionId, committed),
      Retry: (command) => runStartedTurn(command.sessionId, committed.result.envelopes),
      RunShellCommand: (command) =>
        runStartedTurn(command.sessionId, committed.result.envelopes, command.command.trim()),
      CompactSession: (command) => runStartedTurn(command.sessionId, committed.result.envelopes),
      Steer: (command) =>
        Effect.suspend(() => {
          const shell = rt.shellJobs.get(command.sessionId);

          const attachments = committed.attachments ?? [];

          if (shell !== undefined) {
            shell.steers.push({ id: committed.commandId, text: command.text, attachments });

            return Effect.void;
          }

          const record = committed.before.sessions.get(command.sessionId);
          const turn = record === undefined ? undefined : workingTurn(record);
          const harness = live.get(command.sessionId)?.session;

          return recordRefusedSteer(
            rt,
            turn === undefined
              ? null
              : { sessionId: command.sessionId, turnId: turn.id, text: command.text, attachments },
            harness?.steer(command.text, attachments, committed.commandId) ??
              Effect.fail(noHarness(record?.session.harness ?? "harness"))
          );
        }),
      // `dispatch` answers with the recall itself (`steerRecall.ts`).
      RecallSteer: () => Effect.void,
      Interrupt: (command) => {
        const request =
          recordedStop(committed, command.sessionId) ?? repeatStop(committed, command.sessionId);

        return request === undefined
          ? Effect.void
          : interrupt(command.sessionId, command.force === true, request);
      },
      StopBackgroundTasks: (command) => stopBackground(command.sessionId, command.taskIds),
      BackgroundCommand: (command) => backgroundCommand(command.sessionId, command.itemId),
      StopSubagent: (command) =>
        Effect.suspend(
          () =>
            live.get(command.sessionId)?.session.stopSubagent?.(command.subagentId) ?? Effect.void
        ),
      RespondToApproval: (command) => {
        const request = committed.before.sessions
          .get(command.sessionId)
          ?.pending.get(command.requestId);

        return request !== undefined && (daemonOwned(request) || isComputerUseApproval(request))
          ? Effect.void
          : respond(command.sessionId, command.requestId, command.decision);
      },
      SetPermissionMode: (command) => changePermissionModes(command, committed),
      // The next Turn carries the Model and effort to the Harness (TurnInput).
      SetSessionStartLimit: () => Effect.void,
      SetModel: () => Effect.void,
      ArchiveSession: archive,
      OpenInTerminal: (command) => terminal.openInTerminal(command.sessionId),
      ReturnFromTerminal: (command) => terminal.returnFromTerminal(command.sessionId),
      ForkSession: (command) => worktrees.createForFork(command, committed.result.model),
      UnarchiveSession: (command) => worktrees.restore(command.sessionId),
      RemoveWorkspace: (command) => removeWorkspace(command, committed),
      SetWorktreeSetup: () => Effect.void,
      SetWorkspaceHidden: (command) => recheckMissing(command.workspaceId, committed.result.model),
      MoveWorkspace: () => Effect.void,
      RenameSession: () => Effect.void,
      PinSession: () => Effect.void,
      MarkSessionSeen: () => Effect.void,
      // LimitResume follows the committed event and schedules the Continue.
      SetResumeAtReset: () => Effect.void,
      SendFeedback: (command) => runStartedTurn(command.sessionId, committed.result.envelopes),
      AcceptTurns: (command) => revertAfterAccept(rt.store, command),
      LinkPullRequest: () => Effect.void,
      OpenReviewCheckout: (command) => checkouts.opened(command.checkoutId),
      // A new head makes the checkout stale; updating it is the user's call.
      ReportReviewHead: () => Effect.void,
      UpdateReviewCheckout: (command) =>
        checkouts.updated(command.checkoutId, command.discardChanges, committed.before),
      RemoveReviewCheckout: (command) => checkouts.removed(command.checkoutId),
      RecordVerdict: () => Effect.void,
      AddComment: () => Effect.void,
      EditComment: () => Effect.void,
      ResolveComment: () => Effect.void,
      ReopenComment: () => Effect.void,
    });

  return Reactors.of({ react, stopChild });
});

/** What runs after a command commits. */
export class Reactors extends Context.Service<
  Reactors,
  {
    readonly react: (committed: Committed) => Reaction;
    /** Ask for the committed Stop and confirm native work ended, inside the child's reactor lane. */
    readonly stopChild: (child: SessionRecord) => Effect.Effect<boolean, ServiceError>;
  }
>()("polaris/daemon/engine/Reactors") {
  static readonly layer = Layer.effect(Reactors, make);
}
