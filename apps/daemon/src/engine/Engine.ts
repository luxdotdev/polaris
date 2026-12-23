/**
 * The orchestration engine: decides commands, records them, and supervises
 * each Agent Session's Harness.
 *
 *   dispatch ─▶ decide (under the commit lock) ─▶ commit ─▶ ack
 *                                                  └─▶ reactor (after commit, per-session serial)
 *   Harness events ─▶ session machine (session.ts) ─▶ commit ─▶ its effects
 *
 * An ack means the intent is recorded; the reactor opens Harnesses, captures
 * checkpoints, creates or removes Worktrees and so on. Nothing here writes
 * to the database except through `EventStore.commit`.
 *
 * This module wires the parts (see README.md): `runtime.ts` (shared state and
 * `signal`), `supervisor.ts` (Harnesses), `terminal.ts` (hand-off),
 * `worktrees.ts`, `pruning.ts` (checkpoints), `reviewCheckouts.ts`, `reactors.ts`,
 * `dispatch.ts`, `streams.ts`, `recovery.ts`, `limitResume.ts`, `autoArchive.ts` and
 * `idleCompaction.ts`.
 */
import {
  type AutoArchiveSettings,
  type FileError,
  GitError,
  type HostStreamItem,
  type IdleCompactionSettings,
  NotFound,
  type ReviewCheckoutId,
  type ReviewCheckoutStatus,
  type Sequence,
  type SessionId,
  type SuggestedReplySource,
  type TurnId,
  type SessionStreamItem,
  type TerminalLaunch,
  type TurnPage,
  type Turn,
} from "@polaris/protocol";
import { Context, Effect, Layer, Option, PubSub, type Scope, Stream } from "effect";
import { CommentOutdating } from "./commentOutdating.ts";
import type { ServiceError } from "../services.ts";
import { registerHandoffContributor } from "../service/upgrade.ts";
import { type ArchiveFollower, AutoArchive } from "./autoArchive.ts";
import { type Dispatch, Dispatcher } from "./dispatch.ts";
import { IdleCompaction } from "./idleCompaction.ts";
import { suggestReply } from "./suggestedReplies.ts";
import { SuggestedReplyPreference } from "./suggestedReplyPreference.ts";
import { LimitResume } from "./limitResume.ts";
import { CheckpointPruning } from "./pruning.ts";
import { Reactors } from "./reactors.ts";
import { ReviewCheckouts } from "./reviewCheckouts.ts";
import { prepareForUpgrade as prepareSessionsForUpgrade, recoverOnStart } from "./recovery.ts";
import { EngineRuntime } from "./runtime.ts";
import {
  type HostSubscription,
  type SessionSubscription,
  Streams,
  type TurnPageRequest,
} from "./streams.ts";
import { SessionGrants } from "./sessionGrants.ts";
import { AppApprovals } from "./appApprovals.ts";
import { ComputerUseRequests } from "./computerUseRequests.ts";
import { leadDismissVerifier, type VerifyLeadDismissCall } from "./leadDismissCall.ts";
import { SecretRequests } from "./secretRequests.ts";
import { UserDecisions } from "./userDecisions.ts";
import { Supervisor } from "./supervisor.ts";
import { TerminalHandoff } from "./terminal.ts";
import { Worktrees } from "./worktrees.ts";
import { followSubagentReports } from "../subagents/delivery/index.ts";
import { childrenOf } from "../subagents/spawn/lifetime.ts";

export { EngineConfig, type EngineSettings } from "./runtime.ts";

export { SecretOutcome, type SecretRequestInput } from "../secrets/requests.ts";

export { UserDecisionOutcome, type UserDecisionInput } from "./userDecisions.ts";

export class Engine extends Context.Service<
  Engine,
  {
    /** Internal adapter for running an already-committed Polaris Turn. */
    readonly runCommittedTurn: (
      turn: Turn,
      prompt: string,
      origin?: "new-turn" | "continue"
    ) => Effect.Effect<void>;
    readonly canSteerSession: (sessionId: SessionId) => Effect.Effect<boolean>;
    /** True when the live Harness took the steer into the current (or specified) Turn. */
    readonly steerCommittedInput: (
      sessionId: SessionId,
      text: string,
      turnId?: TurnId
    ) => Effect.Effect<boolean>;
    readonly retireLead: (sessionId: SessionId) => Effect.Effect<void>;
    readonly refreshLimitResumes?: Effect.Effect<void>;
    /** Each Schedule's Turn as its prompt reaches the Harness, from now on (`scheduleDelivery.ts`). */
    readonly scheduledDeliveries?: Effect.Effect<Stream.Stream<TurnId>, never, Scope.Scope>;
    /** Its Harness took the prompt but the receipt isn't committed; `scheduledDeliveries` follows. */
    readonly confirmingDelivery?: (turnId: TurnId) => boolean;
    readonly recoveredTurns: ReadonlyArray<{
      readonly sessionId: SessionId;
      readonly interruptionId: string;
    }>;
    readonly dispatch: Dispatch;
    /** Records the git worktrees of a Workspace that Polaris hasn't seen yet (`WorktreeDetected`). */
    readonly detectWorktrees: Worktrees["Service"]["detectExisting"];
    /** An agent's Secret Request on its Turn in flight, until answered or timed out (ADR 0089). */
    readonly requestSecret: SecretRequests["Service"]["request"];
    /** Verifies `vulnerability_dismiss` came from the Lead's own top-level Turn (ADR 0146, V-358). */
    readonly verifyLeadDismissCall: VerifyLeadDismissCall;
    /** Saves a Secret Request's value and answers it `Provided`. */
    readonly provideSecret: SecretRequests["Service"]["provide"];
    /** A Navigator's `message_user` decision, in Needs You until the user answers (ADR 0124). */
    readonly askUser: UserDecisions["Service"]["ask"];
    /** Computer use asks the user for an app, or headed input in it, on the Turn in flight (ADR 0107). */
    readonly authorizeSessionAction: SessionGrants["Service"]["authorize"];
    readonly sessionStartLimit: SessionGrants["Service"]["startLimit"];
    readonly sessionStartLimitSetting: SessionGrants["Service"]["startLimitSetting"];
    readonly setSessionStartLimit: SessionGrants["Service"]["setStartLimit"];
    readonly requestAppApproval: AppApprovals["Service"]["request"];
    /** `request_computer_use` while computer use is off, until it's on or the user says Not now. */
    readonly requestComputerUse: ComputerUseRequests["Service"]["request"];
    readonly subscribeHost: (
      afterSequence: Sequence | null,
      options?: HostSubscription
    ) => Stream.Stream<HostStreamItem>;
    readonly subscribeSession: (
      options: SessionSubscription
    ) => Stream.Stream<SessionStreamItem, NotFound>;
    readonly readTurnPage: (options: TurnPageRequest) => Effect.Effect<TurnPage, NotFound>;
    readonly hasSession: (sessionId: SessionId) => Effect.Effect<boolean>;
    /** Whether `sessionId` is a session this Host knows and has not archived (can host its Browser). */
    readonly hostableSession: (sessionId: SessionId) => Effect.Effect<boolean>;
    /** How to launch the Harness's own TUI for a session that is In Terminal, once known. */
    readonly terminalCommand: (sessionId: SessionId) => Effect.Effect<TerminalLaunch | null>;
    /**
     * Call right before the Daemon replaces itself (execve upgrade). Harnesses that
     * live inside the Daemon process (Claude, `liveCoAttach: false`) are closed
     * cleanly: a Turn in flight ends Interrupted and its session Needs You (the
     * user continues it, as after a restart); other live sessions go Dormant and
     * resume from their cursor on the next Turn. Codex threads live in the shared
     * app-server, which outlives the Daemon, so they are left alone.
     */
    readonly prepareForUpgrade: Effect.Effect<void>;
    /** The same before a Client's Restart daemon; recovery copy says `restart` (ADR 0087). */
    readonly prepareForRestart: Effect.Effect<void>;
    /** When this Host archives Dormant sessions (`autoArchive.ts`). */
    readonly autoArchiveSettings: Effect.Effect<AutoArchiveSettings>;
    readonly setAutoArchiveSettings: (
      settings: AutoArchiveSettings
    ) => Effect.Effect<void, FileError>;
    /** A sibling archive sweep on the same settings and timer (completed Constellations). */
    readonly followAutoArchive: (
      follower: ArchiveFollower
    ) => Effect.Effect<void, never, Scope.Scope>;
    /** The idle compaction setting this Host follows (`idleCompaction.ts`). */
    readonly idleCompactionSettings: Effect.Effect<IdleCompactionSettings>;
    readonly setIdleCompactionSettings: (
      settings: IdleCompactionSettings
    ) => Effect.Effect<void, FileError>;
    /** The Host's Suggested Reply preference (`suggestedReplyPreference.ts`). */
    readonly suggestedReplies: typeof SuggestedReplyPreference.Service;
    /** Commits a Suggested Reply for `turnId`, if it is still the latest, ended Turn (`suggestedReplies.ts`). */
    readonly offerSuggestedReply: (
      sessionId: SessionId,
      turnId: TurnId,
      text: string,
      source: SuggestedReplySource
    ) => Effect.Effect<void, ServiceError>;
    /** A Review Checkout as it is on disk now: what would block an update or removal. */
    readonly checkoutStatus: (
      checkoutId: ReviewCheckoutId
    ) => Effect.Effect<ReviewCheckoutStatus, NotFound | GitError>;
    /** For the Reviewer: a completed Risk Summary covered `head` of this checkout. */
    readonly checkoutReviewed: (
      checkoutId: ReviewCheckoutId,
      head: string,
      mergeBase: string
    ) => Effect.Effect<void, ServiceError>;
  }
>()("polaris/daemon/engine/Engine") {
  static readonly layer = Layer.effect(
    Engine,
    Effect.suspend(() => make)
  ).pipe(Layer.provide(Layer.suspend(() => EngineParts)));
}

/** The Engine's internal parts, each built once on one `EngineRuntime`. */
const EngineParts = Layer.mergeAll(Dispatcher.layer, Streams.layer).pipe(
  Layer.provideMerge(Reactors.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      TerminalHandoff.layer,
      Worktrees.layer,
      CheckpointPruning.layer,
      ReviewCheckouts.layer,
      CommentOutdating.layer
    )
  ),
  Layer.provideMerge(Supervisor.layer),
  Layer.provideMerge(SecretRequests.layer),
  Layer.provideMerge(UserDecisions.layer),
  Layer.provideMerge(AppApprovals.layer),
  Layer.provideMerge(SessionGrants.layer),
  Layer.provideMerge(ComputerUseRequests.layer),
  Layer.provideMerge(EngineRuntime.layer),
  (parts) =>
    Layer.mergeAll(LimitResume.layer, AutoArchive.layer, IdleCompaction.layer).pipe(
      Layer.provideMerge(parts)
    )
);

const make = Effect.gen(function* () {
  const runtime = yield* EngineRuntime;
  const { dispatch } = yield* Dispatcher;
  const { stopChild } = yield* Reactors;
  const supervisor = yield* Supervisor;
  const streams = yield* Streams;
  const pruning = yield* CheckpointPruning;
  const checkouts = yield* ReviewCheckouts;
  const autoArchive = yield* AutoArchive;
  const idleCompaction = yield* IdleCompaction;
  const worktrees = yield* Worktrees;
  const secrets = yield* SecretRequests;
  const decisions = yield* UserDecisions;
  const computerUse = yield* ComputerUseRequests;
  const apps = yield* AppApprovals;
  const grants = yield* SessionGrants;
  const prepareForUpgrade = prepareSessionsForUpgrade(runtime);
  const prepareForRestart = prepareSessionsForUpgrade(runtime, "restart");

  const recoveredTurns = yield* recoverOnStart(runtime);
  yield* checkouts.recover;
  yield* checkouts.followSessions;
  yield* (yield* CommentOutdating).follow;

  // Runs before every exec into a new binary; a failed exec needs nothing undone.
  // See docs/adr/0004-restart-recovery-never-continues-a-turn.md.
  yield* registerHandoffContributor({
    name: "engine",
    collect: () => Effect.succeed({ fds: {}, children: {} }),
    beforeExec: prepareForUpgrade,
  });

  yield* pruning.startSweeper;
  const limitResume = yield* LimitResume;
  yield* limitResume.start;
  yield* autoArchive.start;
  yield* idleCompaction.start;

  const runCommittedTurn: Engine["Service"]["runCommittedTurn"] = (turn, prompt, origin) =>
    runtime
      .serially(turn.sessionId)(
        supervisor.runTurn({
          sessionId: turn.sessionId,
          turnId: turn.id,
          prompt,
          attachments: turn.attachments,
          fresh: origin === "new-turn" && turn.index === 0,
        })
      )
      .pipe(
        Effect.catchCause((cause) => Effect.logError("Committed Turn failed", cause)),
        Effect.asVoid
      );

  yield* followSubagentReports(runtime.store, runtime.engineScope, (turn) =>
    runCommittedTurn(turn, turn.prompt)
  );

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const dedicated = [...runtime.live].filter(([, entry]) => entry.session.signalShutdown);

      for (const [, entry] of dedicated) entry.stopping = true;

      const concurrent = { concurrency: "unbounded", discard: true } as const;

      yield* Effect.forEach(
        dedicated,
        ([, entry]) => entry.session.signalShutdown ?? Effect.void,
        concurrent
      );
      yield* Effect.forEach(dedicated, ([id]) => runtime.stopHarness(id), concurrent);
      yield* Effect.forEach([...runtime.live.keys()], (id) => runtime.stopHarness(id), {
        discard: true,
      });
    })
  );

  return Engine.of({
    refreshLimitResumes: limitResume.refresh,
    scheduledDeliveries: Effect.map(
      PubSub.subscribe(runtime.scheduleDeliveries),
      Stream.fromSubscription
    ),
    confirmingDelivery: (turnId) => runtime.confirmingDeliveries.has(turnId),
    recoveredTurns,
    runCommittedTurn,
    canSteerSession: Effect.fnUntraced(function* (sessionId) {
      const record = (yield* runtime.store.model).sessions.get(sessionId);

      if (record === undefined) return false;
      const driver = yield* runtime.registry.get(record.session.harness).pipe(Effect.option);

      return Option.isSome(driver) && driver.value.capabilities.steer;
    }),
    steerCommittedInput: (sessionId, text, turnId) =>
      runtime
        .serially(sessionId)(
          Effect.gen(function* () {
            const live = runtime.live.get(sessionId);

            if (live === undefined) return false;

            if (turnId !== undefined) {
              const record = (yield* runtime.store.model).sessions.get(sessionId);

              if (!record?.turns.some((turn) => turn.id === turnId && turn.status === "working"))
                return false;
            }

            yield* live.session.steer(text);

            return true;
          })
        )
        .pipe(
          Effect.catchCause((c) =>
            Effect.logWarning("Constellation steer refused; it waits for the next Turn", c).pipe(
              Effect.as(false)
            )
          )
        ),
    retireLead: (sessionId) =>
      Effect.gen(function* () {
        const model = yield* runtime.store.model;

        for (const child of childrenOf(model, sessionId)) {
          yield* runtime
            .serially(child.session.id)(stopChild(child))
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(`Stopping Polaris Subagent ${child.session.id} failed`, cause)
              ),
              Effect.forkIn(runtime.engineScope)
            );
        }

        yield* Effect.all([runtime.cancelIdle(sessionId), runtime.stopHarness(sessionId)], {
          discard: true,
        });
      }),
    dispatch,
    detectWorktrees: worktrees.detectExisting,
    requestSecret: secrets.request,
    verifyLeadDismissCall: leadDismissVerifier(runtime),
    provideSecret: secrets.provide,
    askUser: decisions.ask,
    requestAppApproval: apps.request,
    authorizeSessionAction: grants.authorize,
    sessionStartLimit: grants.startLimit,
    sessionStartLimitSetting: grants.startLimitSetting,
    setSessionStartLimit: grants.setStartLimit,
    requestComputerUse: computerUse.request,
    subscribeHost: streams.subscribeHost,
    subscribeSession: streams.subscribeSession,
    readTurnPage: streams.readTurnPage,
    hasSession: (sessionId) =>
      Effect.map(runtime.store.model, (model) => model.sessions.has(sessionId)),
    hostableSession: (sessionId) =>
      Effect.map(runtime.store.model, (model) => {
        const record = model.sessions.get(sessionId);

        return record !== undefined && record.session.state !== "archived";
      }),
    terminalCommand: (sessionId) =>
      Effect.sync(() => runtime.terminalLaunch.get(sessionId) ?? null),
    prepareForUpgrade,
    prepareForRestart,
    autoArchiveSettings: autoArchive.settings,
    setAutoArchiveSettings: autoArchive.setSettings,
    followAutoArchive: autoArchive.follow,
    idleCompactionSettings: idleCompaction.settings,
    setIdleCompactionSettings: idleCompaction.setSettings,
    suggestedReplies: yield* SuggestedReplyPreference,
    offerSuggestedReply: (sessionId, turnId, text, source) =>
      Effect.asVoid(
        runtime.recordFor(sessionId, (record) => suggestReply(record, turnId, text, source))
      ),
    checkoutReviewed: checkouts.reviewed,
    checkoutStatus: (checkoutId) =>
      checkouts.status(checkoutId).pipe(
        Effect.catchTag("ServiceError", (error) =>
          Effect.fail(new GitError({ cwd: "", message: error.message }))
        ),
        Effect.flatMap((status) =>
          status === null
            ? Effect.fail(new NotFound({ what: "review checkout", id: checkoutId }))
            : Effect.succeed(status)
        )
      ),
  });
});
