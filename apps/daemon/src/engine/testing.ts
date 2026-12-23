/**
 * Fakes for engine tests: a scriptable Harness driver and in-memory
 * Checkpoints, WorktreeTracker and AttachmentStore. Not used in production.
 */
import type { SharedMemoryEligibility } from "../sharedMemory/eligibility.ts";
import type { SharedMemory } from "../sharedMemory/service.ts";
import { SuggestedReplyPreference } from "./suggestedReplyPreference.ts";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type ApprovalDecision,
  Attachment,
  AttachmentId,
  CommandId,
  type HarnessKind,
  type PermissionMode,
  type RequestId,
  type SessionId,
  type WorkspaceId,
  TurnItem,
} from "@polaris/protocol";
import {
  type Cause,
  Clock,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Queue,
  Stream,
} from "effect";
import type { CheckpointPolicy } from "../git/prune.ts";
import {
  type HarnessDriver,
  type HarnessError,
  HarnessEvent,
  type OpenOptions,
  type TurnInput,
} from "../harness/HarnessDriver.ts";
import {
  AttachmentStore,
  Checkpoints,
  HarnessRegistry,
  ReviewCheckoutGit,
  type WorktreeInfo,
  WorktreeTracker,
} from "../services.ts";
import { tempDir as sharedTempDir } from "../platform/tempDir.testing.ts";
import { EventStore, StoreConfig } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { DEFAULT_HARNESS_START_TIMEOUT } from "./supervisor.start.ts";
import { DEFAULT_INTERRUPT_GRACE } from "./runtime.ts";
import { Engine, EngineConfig, type EngineSettings } from "./Engine.ts";

// ── Harness ────────────────────────────────────────────────────────────────

export interface FakeHarnessSession {
  readonly options: OpenOptions;
  readonly turns: Array<TurnInput>;
  readonly responses: Array<{ requestId: RequestId; decision: ApprovalDecision }>;
  readonly steers: Array<string>;
  /** Each steer's attachments, in the order of `steers`. */
  readonly steerAttachments: Array<ReadonlyArray<Attachment>>;
  /** Each steer's id, in the order of `steers`, and the ids the engine asked it to take back. */
  readonly steerIds: Array<string | undefined>;
  readonly recalls: Array<string>;
  /** Background task ids the engine asked it to stop. */
  readonly stopped: Array<string>;
  /** Subagents the engine asked it to stop. */
  readonly stoppedSubagents: Array<string>;
  /** Running commands the engine moved to the background (null: every one). */
  readonly backgrounded: Array<string | null>;
  /** Permission modes the engine switched it to, in order. */
  readonly modes: Array<PermissionMode>;
  interrupts: number;
  closed: boolean;
  /** Push a Harness event, as if the vendor process emitted it. */
  readonly emit: (...events: ReadonlyArray<HarnessEvent>) => void;
}

export interface FakeDriver {
  readonly driver: HarnessDriver;
  readonly sessions: Array<FakeHarnessSession>;
  readonly latest: (sessionId: SessionId) => FakeHarnessSession | undefined;
  /** With `sharedServer`: how often `restartServer` ran. */
  readonly server: { restarts: number };
  /** With `follow`: what the terminal UI reports while the session is In Terminal. */
  readonly follow: {
    readonly emit: (sessionId: SessionId, ...events: ReadonlyArray<HarnessEvent>) => void;
    readonly released: Array<SessionId>;
  };
}

/** The fake's `recallSteer`: records the id asked for, then answers as the test says. */
const recalled =
  (
    session: FakeHarnessSession,
    answer: (steerId: string) => Effect.Effect<boolean, HarnessError>
  ) =>
  (steerId: string) =>
    Effect.suspend(() => {
      session.recalls.push(steerId);

      return answer(steerId);
    });

export const makeFakeDriver = (
  kind: HarnessKind,
  options: {
    readonly steer?: boolean;
    /** Takes attachments in a steer (default: as `steer`). */
    readonly steerAttachments?: boolean;
    readonly liveCoAttach?: boolean;
    readonly switchModel?: boolean;
    /** Offer `backgroundCommand` (default true). */
    readonly backgroundCommand?: boolean;
    /** Offer `stopSubagent` (default true). */
    readonly stopSubagent?: boolean;
    /** What `backgroundCommand` answers (default: it moved the command). */
    readonly backgroundReply?: () => Effect.Effect<boolean, HarnessError>;
    /** Reads the user's shell commands (`RunShellCommand`), like Claude. */
    readonly shellCommand?: boolean;
    /** Compacts on a `/compact` Turn (`CompactSession`), like Claude and Codex. */
    readonly compact?: boolean;
    readonly constellations?: boolean;
    /** Holds an Inspector read-only (default: Codex and Claude, as the real drivers declare). */
    readonly inspector?: boolean;
    /** Events emitted in reply to each Turn; default is none (the test drives it). */
    readonly onTurn?: (
      input: TurnInput,
      session: FakeHarnessSession
    ) => ReadonlyArray<HarnessEvent>;
    readonly onInterrupt?: (session: FakeHarnessSession) => ReadonlyArray<HarnessEvent>;
    /** How the interrupt call itself ends (default: at once); `Effect.never` is one that hangs. */
    readonly interruptReply?: Effect.Effect<void, HarnessError>;
    /**
     * These sessions run on one server that closing a session doesn't stop, like Codex's
     * app-server: `closeIfExclusive` refuses, and `restartServer` ends every open session.
     */
    readonly sharedServer?: (sessionId: SessionId) => boolean;
    /** Offer `terminalFollow`, like Claude's hooks. */
    readonly follow?: boolean;
    /** The Harness refuses each steer with this error, after recording it if `recorded`. */
    readonly refuseSteer?: HarnessError;
    /** It can take a steer back, and what it answers; absent like a Harness that can't. */
    readonly recallSteer?: (steerId: string) => Effect.Effect<boolean, HarnessError>;
    /** Permission modes it can't keep, with why, like Cursor CLI's supervised. */
    readonly refusedModes?: Partial<Record<PermissionMode, string>>;
  } = {}
): FakeDriver => {
  const sessions: Array<FakeHarnessSession> = [];
  const server = { restarts: 0 };
  const serverQueues = new Set<Queue.Queue<HarnessEvent, Cause.Done>>();
  const { recallSteer, sharedServer } = options;

  /** The server goes away under every session on it: their event streams end. */
  const restartServer = Effect.sync(() => {
    server.restarts += 1;

    for (const queue of serverQueues) Queue.endUnsafe(queue);
    serverQueues.clear();

    return true;
  });

  const followQueues = new Map<SessionId, Queue.Queue<HarnessEvent, Cause.Done>>();

  const followQueue = (sessionId: SessionId) => {
    let queue = followQueues.get(sessionId);

    if (queue === undefined) {
      queue = Effect.runSync(Queue.unbounded<HarnessEvent, Cause.Done>());
      followQueues.set(sessionId, queue);
    }

    return queue;
  };

  const released: Array<SessionId> = [];

  const terminalFollow: HarnessDriver["terminalFollow"] = {
    events: (sessionId: SessionId) => Stream.fromQueue(followQueue(sessionId)),
    release: (sessionId: SessionId) =>
      Effect.sync(() => {
        released.push(sessionId);
        Queue.endUnsafe(followQueue(sessionId));
        followQueues.delete(sessionId);
      }),
  };

  const perSession: HarnessDriver = {
    kind,
    capabilities: {
      steer: options.steer ?? false,
      steerAttachments: options.steerAttachments ?? options.steer ?? false,
      recallSteer: recallSteer !== undefined,
      liveCoAttach: options.liveCoAttach ?? false,
      switchModel: options.switchModel ?? true,
      stopBackground: true,
      backgroundCommand: options.backgroundCommand ?? true,
      stopSubagent: options.stopSubagent ?? true,
      shellCommand: options.shellCommand ?? false,
      compact: options.compact ?? false,
      // As the real drivers declare: Codex and Claude attach Constellations.
      constellations: options.constellations ?? (kind === "codex" || kind === "claude"),
      inspector: options.inspector ?? (kind === "codex" || kind === "claude"),
      refusedModes: options.refusedModes ?? {},
    },
    probe: Effect.succeed({ available: true, version: "fake", detail: null }),
    open: (openOptions) =>
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<HarnessEvent, Cause.Done>();
        const shared = () => sharedServer?.(openOptions.sessionId) ?? false;

        if (sharedServer !== undefined) serverQueues.add(queue);

        let activeTurn: TurnInput["turnId"] | null = null;

        const session: FakeHarnessSession = {
          options: openOptions,
          turns: [],
          responses: [],
          steers: [],
          steerAttachments: [],
          steerIds: [],
          recalls: [],
          stopped: [],
          stoppedSubagents: [],
          backgrounded: [],
          modes: [],
          interrupts: 0,
          closed: false,
          emit: (...events) => {
            for (const event of events) {
              if (HarnessEvent.$is("TurnStarted")(event)) activeTurn = event.turnId;

              if (HarnessEvent.$is("TurnEnded")(event) && activeTurn === event.turnId)
                activeTurn = null;
              Queue.offerUnsafe(queue, event);
            }
          },
        };

        sessions.push(session);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            session.closed = true;
          }).pipe(Effect.andThen(Queue.end(queue)))
        );

        return {
          events: Stream.fromQueue(queue),
          sendTurn: (input) =>
            Effect.sync(() => {
              activeTurn = input.turnId;
              session.turns.push(input);
              session.emit(...(options.onTurn?.(input, session) ?? []));
            }),
          steerTurn: (input) =>
            Effect.sync(() => {
              if (activeTurn !== input.turnId) return false;
              session.turns.push(input);
              session.emit(...(options.onTurn?.(input, session) ?? []));

              return true;
            }),
          steer: (text, attachments = [], steerId) =>
            options.refuseSteer === undefined
              ? Effect.sync(() => {
                  session.steers.push(text);
                  session.steerAttachments.push(attachments);
                  session.steerIds.push(steerId);
                })
              : Effect.fail(options.refuseSteer),
          recallSteer: recallSteer && recalled(session, recallSteer),
          interrupt: Effect.sync(() => {
            session.interrupts++;
            session.emit(...(options.onInterrupt?.(session) ?? []));
          }).pipe(Effect.andThen(options.interruptReply ?? Effect.void)),
          restartServer:
            sharedServer === undefined ? undefined : () => ({ owner: server, stop: restartServer }),
          closeIfExclusive: (begin: Effect.Effect<boolean>) =>
            Effect.suspend(() => (shared() ? Effect.succeed(false) : begin)),
          stopBackground: (taskIds) => Effect.sync(() => void session.stopped.push(...taskIds)),
          stopSubagent: (id) => Effect.sync(() => void session.stoppedSubagents.push(id)),
          backgroundCommand: (itemId) =>
            Effect.sync(() => session.backgrounded.push(itemId)).pipe(
              Effect.andThen(options.backgroundReply?.() ?? Effect.succeed(true))
            ),
          respond: (requestId, decision) =>
            Effect.sync(() => void session.responses.push({ requestId, decision })),
          setPermissionMode: (mode) => Effect.sync(() => void session.modes.push(mode)),
          terminalCommand: Effect.succeed([kind, "--resume", openOptions.resumeCursor ?? "new"]),
        };
      }),
  };

  const driver: HarnessDriver = options.follow ? { ...perSession, terminalFollow } : perSession;

  return {
    driver,
    sessions,
    server,
    latest: (sessionId) => sessions.filter((s) => s.options.sessionId === sessionId).at(-1),
    follow: {
      emit: (sessionId, ...events) => {
        for (const event of events) Queue.offerUnsafe(followQueue(sessionId), event);
      },
      released,
    },
  };
};

/** Scripted reply: start the Turn, answer, complete. */
export const completesTurns =
  (cursor = "cursor-1") =>
  (input: TurnInput): ReadonlyArray<HarnessEvent> => [
    HarnessEvent.CursorAssigned({ cursor }),
    HarnessEvent.TurnStarted({ turnId: input.turnId, prompt: input.prompt }),
    HarnessEvent.ItemCompleted({
      turnId: input.turnId,
      item: TurnItem.cases.AssistantMessage.make({
        id: `msg-${input.turnId}`,
        text: `re: ${input.prompt}`,
      }),
    }),
    HarnessEvent.TurnEnded({ turnId: input.turnId, status: "completed", error: null }),
  ];

// ── Services ───────────────────────────────────────────────────────────────

export interface Fakes {
  readonly checkpoints: Array<{ sessionId: SessionId; label: string }>;
  readonly worktrees: Map<string, Array<WorktreeInfo>>;
  readonly worktreeCalls: Array<{ op: "create" | "remove"; path: string; detail: unknown }>;
  readonly archived: Array<SessionId>;
  readonly onArchived?: (sessionId: SessionId) => Effect.Effect<void>;
  /** Workspaces whose staged attachments the engine asked to delete. */
  readonly removedWorkspaces: Array<WorkspaceId>;
  readonly attachments: Map<AttachmentId, Attachment>;
}

/** A fake Harness and the fakes around an Engine, for test helpers outside a test file. */
export const fakeEngineParts = (kind: HarnessKind = "codex") => ({
  driver: makeFakeDriver(kind),
  fakes: makeFakes(),
});

export const makeFakes = (): Fakes => ({
  checkpoints: [],
  worktrees: new Map(),
  worktreeCalls: [],
  archived: [],
  removedWorkspaces: [],
  attachments: new Map(),
});

export const fakeServices = (
  fakes: Fakes,
  drivers: ReadonlyArray<FakeDriver>,
  suggestedRepliesPath: string = join(tempDir(), "suggested-replies.json")
) =>
  Layer.mergeAll(
    SuggestedReplyPreference.layer(suggestedRepliesPath),
    Layer.succeed(Checkpoints)({
      capture: ({ sessionId, turnId, label }) =>
        Effect.sync(() => {
          fakes.checkpoints.push({ sessionId, label });

          return {
            ref: `refs/polaris/checkpoints/${sessionId}/${turnId}/${label}`,
            commit: `commit-${fakes.checkpoints.length}`,
          };
        }),
    }),
    Layer.succeed(WorktreeTracker)({
      list: (repoPath) => Effect.sync(() => fakes.worktrees.get(repoPath) ?? []),
      watch: () => Stream.empty,
      create: ({ repoPath, path, branch, baseRef }) =>
        Effect.sync(() => {
          const info: WorktreeInfo = { path, branch, head: "abc123", isMain: false };
          fakes.worktrees.set(repoPath, [...(fakes.worktrees.get(repoPath) ?? []), info]);
          fakes.worktreeCalls.push({ op: "create", path, detail: { branch, baseRef } });

          return info;
        }),
      remove: ({ repoPath, path, deleteBranchIfMerged }) =>
        Effect.sync(() => {
          fakes.worktrees.set(
            repoPath,
            (fakes.worktrees.get(repoPath) ?? []).filter((w) => w.path !== path)
          );
          fakes.worktreeCalls.push({ op: "remove", path, detail: { deleteBranchIfMerged } });
        }),
    }),
    Layer.succeed(AttachmentStore)({
      stage: (options) =>
        Effect.sync(() => {
          const attachment = new Attachment({
            id: AttachmentId.make(`att-${fakes.attachments.size + 1}`),
            name: options.name,
            mimeType: options.mimeType,
            size: options.bytes instanceof Uint8Array ? options.bytes.byteLength : 0,
            hostPath: `/staging/${options.name}`,
            width: null,
            height: null,
          });

          fakes.attachments.set(attachment.id, attachment);

          return attachment;
        }),
      get: (ids) => Effect.sync(() => ids.flatMap((id) => fakes.attachments.get(id) ?? [])),
      onSessionArchived: (sessionId) =>
        Effect.sync(() => void fakes.archived.push(sessionId)).pipe(
          Effect.andThen(() => fakes.onArchived?.(sessionId) ?? Effect.void)
        ),
      onWorkspaceRemoved: (workspaceId) =>
        Effect.sync(() => void fakes.removedWorkspaces.push(workspaceId)),
    }),
    Layer.succeed(HarnessRegistry)({
      get: (kind) => {
        const found = drivers.find((d) => d.driver.kind === kind);

        return found
          ? Effect.succeed(found.driver)
          : Effect.die(new Error(`no fake driver for ${kind}`));
      },
      all: Effect.succeed(drivers.map((d) => d.driver)),
    })
  );

/**
 * Review Checkout git that never finishes a fetch or removal, so a test sees
 * the states the commands leave; tests of the git side provide `ReviewCheckoutGitLive`.
 */
const pendingSteps: ReviewCheckoutGit["Service"] = {
  fetchPullRequest: () => Effect.never,
  pinCommits: () => Effect.never,
  ensure: () => Effect.void,
  inspect: () => Effect.succeed({ present: true, dirtyPaths: [], localCommits: 0 }),
  move: () => Effect.void,
  remove: () => Effect.never,
  markReviewed: () => Effect.void,
  interdiff: () => Effect.die(new Error("no interdiff in the pending fake")),
};

export const pendingReviewCheckoutGit = Layer.succeed(ReviewCheckoutGit)(pendingSteps);

/** `pendingReviewCheckoutGit` with some of its steps replaced. */
export const reviewCheckoutGitWith = (steps: Partial<ReviewCheckoutGit["Service"]>) =>
  Layer.succeed(ReviewCheckoutGit)({ ...pendingSteps, ...steps });

/** Engine + EventStore over `filename`, with fakes for everything else. */
export const engineLayer = (options: {
  readonly filename: string;
  readonly fakes: Fakes;
  readonly drivers: ReadonlyArray<FakeDriver>;
  readonly idleTimeout?: Duration.Input;
  readonly backgroundIdleTimeout?: Duration.Input;
  readonly checkpointPolicy?: CheckpointPolicy;
  /** The checkpoint sweeper is off unless a test sets this. */
  readonly checkpointSweepInterval?: Duration.Input;
  /** Items buffered per live subscriber (StoreConfig). */
  readonly subscriberCapacity?: number;
  /** Wrap the real store for controlled disappearance or stream closure tests. */
  readonly wrapStore?: (store: EventStore["Service"]) => EventStore["Service"];
  readonly sharedMemory?: Layer.Layer<SharedMemory | SharedMemoryEligibility, never, EventStore>;
  /** Default: `pendingReviewCheckoutGit`. */
  readonly reviewCheckoutGit?: Layer.Layer<ReviewCheckoutGit>;
  /** Default: the fake, which writes no refs; `CheckpointsLive` snapshots real repositories. */
  readonly checkpoints?: Layer.Layer<Checkpoints>;
  readonly worktrees?: Layer.Layer<WorktreeTracker>;
  readonly resumeAtResetGrace?: Duration.Input;
  readonly harnessStartTimeout?: Duration.Input;
  /** Default: the Engine's own (5 seconds). */
  readonly interruptGrace?: Duration.Input;
  readonly steerRecallTimeout?: Duration.Input;
  /** The auto-archive sweep is off unless a test sets this. */
  readonly autoArchiveSweepInterval?: Duration.Input;
  /** Default: `auto-archive-settings.json` next to `filename`. */
  readonly autoArchiveSettingsPath?: string;
  /** Default: `idle-compaction-settings.json` next to `filename`. */
  readonly idleCompactionSettingsPath?: string;
  /** Default: `suggested-replies.json` next to `filename`. */
  readonly suggestedReplySettingsPath?: string;
}) => {
  const baseStore = EventStore.layerSqlite(options.filename).pipe(
    Layer.provide(
      Layer.succeed(StoreConfig)({ subscriberCapacity: options.subscriberCapacity ?? 4096 })
    )
  );

  const store =
    options.wrapStore === undefined
      ? baseStore
      : Layer.effect(EventStore, Effect.map(EventStore, options.wrapStore)).pipe(
          Layer.provide(baseStore)
        );

  const settings: EngineSettings = {
    idleTimeout: options.idleTimeout ?? Duration.minutes(30),
    backgroundIdleTimeout: options.backgroundIdleTimeout ?? Duration.hours(8),
    checkpointSweepInterval: options.checkpointSweepInterval ?? null,
    resumeAtResetGrace: options.resumeAtResetGrace ?? Duration.zero,
    harnessStartTimeout: options.harnessStartTimeout ?? DEFAULT_HARNESS_START_TIMEOUT,
    interruptGrace: options.interruptGrace ?? DEFAULT_INTERRUPT_GRACE,
    steerRecallTimeout: options.steerRecallTimeout ?? "3 seconds",
    autoArchiveSweepInterval: options.autoArchiveSweepInterval ?? null,
    autoArchiveSettingsPath:
      options.autoArchiveSettingsPath ??
      join(dirname(options.filename), "auto-archive-settings.json"),
    idleCompactionSettingsPath:
      options.idleCompactionSettingsPath ??
      join(dirname(options.filename), "idle-compaction-settings.json"),
  };

  const services = fakeServices(
    options.fakes,
    options.drivers,
    options.suggestedReplySettingsPath ?? join(dirname(options.filename), "suggested-replies.json")
  );

  return Engine.layer.pipe(
    Layer.provide(options.sharedMemory ?? Layer.empty),
    Layer.provideMerge(store),
    Layer.provide(options.checkpoints ?? Layer.empty),
    Layer.provide(options.worktrees ?? Layer.empty),
    Layer.provide(
      options.checkpoints === undefined ? services : Layer.merge(services, options.checkpoints)
    ),
    Layer.provide(options.reviewCheckoutGit ?? pendingReviewCheckoutGit),
    Layer.provide(
      Layer.succeed(EngineConfig)(
        options.checkpointPolicy === undefined
          ? settings
          : { ...settings, checkpointPolicy: options.checkpointPolicy }
      )
    )
  );
};

// ── Helpers ────────────────────────────────────────────────────────────────

/** Removed after the test, retrying while Windows still holds the event store's files. */
export const tempDir = (): string => sharedTempDir("polaris-engine-");

/** A directory that looks like a git repository to RegisterWorkspace. */
export const fakeRepo = (root = tempDir()): string => {
  const dir = join(root, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });

  return dir;
};

let commandCounter = 0;

export const cid = (label = "cmd"): CommandId => CommandId.make(`${label}-${++commandCounter}`);

const DEFAULT_WAIT_MS = 10_000;

const liveClock = Clock.Clock.defaultValue();

const hangGuard = (helper: string, timeout: number, describe: () => string) =>
  liveClock
    .sleep(Duration.millis(timeout))
    .pipe(
      Effect.andThen(() =>
        Effect.die(new Error(`${helper} timed out after ${timeout} ms: ${describe()}`))
      )
    );

/** Subscribe before reading the model so a commit between those steps is not missed. */
export const waitForModel = (matches: (model: ReadModel) => boolean, what = "") =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const commits = yield* store.subscribe({ filter: Predicate.isTagged("Event") });
      const current = yield* store.model;

      if (matches(current)) return current;

      const next = yield* commits.pipe(
        Stream.mapEffect(() => store.model),
        Stream.filter(matches),
        Stream.runHead
      );

      return Option.getOrThrowWith(
        next,
        () => new Error(`Commit feed ended while waiting for: ${what || matches.toString()}`)
      );
    })
  );

/** Follow committed model changes until `predicate` holds; `what` names it on timeout. */
export const waitFor = (
  predicate: (model: ReadModel) => boolean,
  timeout = DEFAULT_WAIT_MS,
  what = ""
) =>
  Effect.raceFirst(
    waitForModel(predicate, what),
    hangGuard("waitFor", timeout, () => what || predicate.toString())
  );

/** Wait for a plain condition outside the read model (e.g. a fake's call log). */
export const waitUntil = (condition: () => boolean, timeout = DEFAULT_WAIT_MS, what = "") =>
  Effect.gen(function* () {
    while (!condition()) yield* liveClock.sleep(Duration.millis(5));
  }).pipe(Effect.raceFirst(hangGuard("waitUntil", timeout, () => what || condition.toString())));
