/**
 * Bugs the ENG-209 verification work found, kept as regression tests once
 * fixed. A new finding that cannot be fixed in the same change goes here as a
 * `test.todo` (`bun test --todo` runs them). See `packages/spec/README.md`
 * ("Findings").
 */
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { toQuint, toUnits } from "../../../../packages/spec/scripts/replay.ts";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type DaemonClient, openHostFeed } from "@polaris/client";
import {
  ApprovalDecision,
  BackgroundTask,
  Command,
  CommandRejected,
  DomainEvent,
  HostStreamItem,
  RequestId,
  SessionId,
  Sequence,
  SessionPlacement,
  type SubscribeHost,
  TurnId,
  TurnItem,
  ConstellationCommand,
  PlanOperation,
  ReviewAction,
} from "@polaris/protocol";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  type Layer,
  Option,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { Engine } from "../engine/Engine.ts";
import { decideConstellation } from "../engine/constellation.ts";
import type { ConstellationContext } from "../engine/constellation.inputs.ts";
import {
  A,
  CID,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
  task,
} from "../engine/constellation.testing.ts";
import { traceBatch, traceJson } from "./constellationTrace.testing.ts";
import { confirms } from "../engine/Engine.interrupt.testing.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitForModel,
  waitUntil,
  type FakeHarnessSession,
} from "../engine/testing.ts";
import { EventStore, LiveItem } from "../store/EventStore.ts";
import { abstractEvent } from "./engine.reference.testing.ts";

type Env = Engine | EventStore;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env | Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "mac" })
  );

const startSession = (sessionId: SessionId) =>
  Effect.gen(function* () {
    const repo = fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* waitFor((m) => m.workspaces.size === 1);
    const workspace = [...model.workspaces.values()][0]!;
    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Fix the flaky test",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
  });

/**
 * Finding 1. `HostConnection` opens the host feed with `gapless: true`, but the
 * Daemon's host stream leaves out session-only events (`TurnItemCompleted`,
 * `CheckpointRecorded`), so its sequences have gaps whenever a Turn records an
 * item or a checkpoint. The feed sees the gap, reopens from its last sequence,
 * the replay has the same gap, and it reopens again: the host feed never moves
 * past the first session-only event and resubscribes in a tight loop (thousands
 * of times in a fraction of a second here). Spec: `hostFeedCanProgress` in
 * packages/spec/polaris.qnt (violated in `current`, holds in `fixed`).
 *
 * Fixed: `openHostFeed` (`resume.ts`) opens the host feed with `gapless: false` (the
 * dedupe by sequence is enough: a dropped subscriber's stream ends, it is never
 * skipped), and a feed's reopens that make no progress back off.
 */
test("the host feed follows a Turn that records items and checkpoints", async () => {
  const claude = makeFakeDriver("claude", { onTurn: completesTurns() });

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [claude],
  });

  const result = await run(
    layer,
    Effect.gen(function* () {
      const engine = yield* Engine;
      const opens: Array<number | null> = [];

      // The Engine's host stream behind the Client's own feed, so `openHostFeed`'s options are under test.
      // SAFETY: `openHostFeed` calls only `subscribeHost` on its client.
      const client = Object.assign(Object.create(null) as DaemonClient, {
        subscribeHost: ({ afterSequence }: { readonly afterSequence: Sequence | null }) => {
          opens.push(afterSequence);

          return engine.subscribeHost(afterSequence);
        },
      });

      const feed = yield* openHostFeed({
        next: () => Effect.succeed({ epoch: 1, client }),
      });

      yield* Effect.forkScoped(Stream.runDrain(feed.stream));
      yield* waitUntil(() => feed.lastSequence() !== null, undefined, "the feed's Snapshot");
      yield* startSession(SessionId.make("s1"));

      const model = yield* waitFor(
        (m) => m.sessions.get(SessionId.make("s1"))?.session.state === "idle"
      );

      yield* waitUntil(
        () => (feed.lastSequence() ?? 0) >= model.sequence,
        undefined,
        "the feed to catch up"
      );

      return { last: feed.lastSequence(), cut: model.sequence, opens: opens.length };
    })
  );

  // Before the fix: last was stuck at the event before the first CheckpointRecorded, opens in the thousands.
  expect(result.last).toBe(result.cut);
  expect(result.opens).toBeLessThan(5);
});

/**
 * Finding 2. `ArchiveSession` is accepted while the session is In Terminal even
 * with a Turn in flight there (the session machine only refuses in its `live` states, Idle / Working /
 * Needs You), and it neither ends that Turn nor withdraws its pending
 * approvals. Recovery skips Archived sessions, so after a Daemon restart the
 * archived session still has a `working` Turn and a pending approval, against
 * the recovery rule (a working Turn becomes Interrupted, pending approvals are
 * withdrawn). Spec: `restartWithdrawsApprovals` / the recovery rule; the spec
 * does not model Archive, so this one came from reading the code next to it.
 *
 * Fixed: `ArchiveSession` is refused while a Turn is in flight in every state,
 * with the live states' reason, so an Archived session never holds a working
 * Turn or a pending approval (spec: `archivedIsClosed`). Recovery also closes
 * what an older log left open in an Archived session.
 */
test("archiving an In Terminal session mid-Turn is refused, and nothing is left open after a restart", async () => {
  const filename = join(tempDir(), "state.sqlite");
  const fakes = makeFakes();
  const s = SessionId.make("s-tui");
  const claude = makeFakeDriver("claude", { onTurn: completesTurns(), follow: true });
  await run(
    engineLayer({ filename, fakes, drivers: [claude] }),
    Effect.gen(function* () {
      yield* startSession(s);
      yield* dispatch(Command.cases.OpenInTerminal.make({ sessionId: s }));
      yield* waitFor((m) => m.sessions.get(s)?.session.state === "in-terminal");
      // The user types a Turn in the terminal UI, which asks for approval.
      const turnId = TurnId.make("t-typed");
      claude.follow.emit(
        s,
        HarnessEvent.TurnStarted({ turnId, prompt: "typed in the TUI" }),
        HarnessEvent.ApprovalRequested({
          turnId,
          requestId: RequestId.make("req-tui"),
          kind: "command",
          title: "Run a command",
          detail: null,
          options: [],
        })
      );
      yield* waitFor((m) => (m.sessions.get(s)?.pending.size ?? 0) === 1);

      const refused = yield* Effect.flip(
        dispatch(Command.cases.ArchiveSession.make({ sessionId: s, deleteMergedBranch: false }))
      );

      expect(refused).toBeInstanceOf(CommandRejected);
      expect(refused).toMatchObject({ reason: "interrupt the Turn in flight before archiving" });
      // The Turn ends in the terminal UI (its request goes with it); then Archive is accepted.
      claude.follow.emit(s, HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
      yield* waitFor((m) => (m.sessions.get(s)?.pending.size ?? 1) === 0);
      yield* dispatch(
        Command.cases.ArchiveSession.make({ sessionId: s, deleteMergedBranch: false })
      );
      yield* waitFor((m) => m.sessions.get(s)?.session.state === "archived");
    })
  );
  await run(
    engineLayer({ filename, fakes, drivers: [makeFakeDriver("claude")] }),
    Effect.gen(function* () {
      const record = (yield* Effect.flatMap(EventStore, (store) => store.model)).sessions.get(s)!;
      expect(record.session.state).toBe("archived");
      expect(record.turns.filter((t) => t.status === "working")).toEqual([]);
      expect(record.pending.size).toBe(0);
    })
  );
});

/**
 * Finding 3. The engine records a Harness's `ApprovalRequested` whatever the
 * state of its Turn. A request that arrives after the Turn ended (a stale or
 * misbehaving Harness) puts the session in Needs You with no Turn in flight;
 * answering it moves the session to Working, still with no Turn; and then
 * `SendTurn` is refused ("wait for the Turn to end") until a Daemon restart
 * sends the session Dormant. Found by trace validation: the spec's
 * `harnessReports` only lets a Harness ask during a Turn, and replaying a log
 * where the fake Harness asked right after ending its Turn failed there.
 *
 * Fixed: the session machine ignores an `ApprovalRequested` whose `turnId` is
 * not the session's Turn in flight, as `TurnEnded` ignores a Turn that is not
 * working, and answering (or withdrawing) the last request moves a session to
 * Working only with a Turn in flight (spec: `approvalsNeedATurn`,
 * `workingHasATurn`).
 */
test("a late approval request cannot leave a session Working without a Turn", async () => {
  const codex = makeFakeDriver("codex");
  const s = SessionId.make("s-late");
  await run(
    engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [codex],
    }),
    Effect.gen(function* () {
      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => m.workspaces.size === 1);
      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId: s,
          workspaceId: [...model.workspaces.values()][0]!.id,
          harness: "codex",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "go",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(s)?.session.state === "working");
      const harness = codex.latest(s)!;
      const turnId = harness.turns[0]!.turnId;
      harness.emit(
        HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }),
        HarnessEvent.ApprovalRequested({
          turnId,
          requestId: RequestId.make("req-late"),
          kind: "command",
          title: "Run a command",
          detail: null,
          options: [],
        }),
        // Handled after the late request, so once it is recorded the request was too, or was ignored.
        HarnessEvent.BackgroundTasksChanged({
          tasks: [new BackgroundTask({ id: "build", kind: "command", description: "Build" })],
        })
      );
      yield* waitFor((m) => m.sessions.get(s)?.session.backgroundTasks.length === 1);
      const late = (yield* Effect.flatMap(EventStore, (store) => store.model)).sessions.get(s)!;
      expect(late.pending.size).toBe(0);
      expect(late.session.state).toBe("idle");

      // The late request was never recorded, so there is nothing to answer.
      const answered = yield* Effect.flip(
        dispatch(
          Command.cases.RespondToApproval.make({
            sessionId: s,
            requestId: RequestId.make("req-late"),
            decision: ApprovalDecision.cases.Allow.make({ remember: false }),
          })
        )
      );

      expect(answered).toBeInstanceOf(CommandRejected);
      expect(answered).toMatchObject({ reason: "request req-late is already resolved" });

      // With no Turn in flight, a new one must be accepted.
      const sent = yield* Effect.exit(
        dispatch(Command.cases.SendTurn.make({ sessionId: s, prompt: "next", attachments: [] }))
      );

      expect(sent._tag).toBe("Success");
    })
  );
});

/**
 * Finding 4 (M2, found while specifying `AcceptTurns`). Accepting an
 * Interrupted Turn, then Continue, resumed that same Turn: work the user had
 * accepted changed after they accepted it. Spec: `acceptedNeverInFlight`
 * (mutant `finding4`).
 *
 * Fixed in the same change: Continue is refused once the Interrupted Turn is
 * accepted; a new Turn carries on instead.
 */
test("an accepted Interrupted Turn is not continued", async () => {
  const filename = join(tempDir(), "state.sqlite");
  const fakes = makeFakes();
  const s = SessionId.make("s-accept");
  await run(
    engineLayer({ filename, fakes, drivers: [makeFakeDriver("claude")] }),
    Effect.gen(function* () {
      const repo = fakeRepo();
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => m.workspaces.size === 1);
      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId: s,
          workspaceId: [...model.workspaces.values()][0]!.id,
          harness: "claude",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "Fix the flaky test",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(s)?.turns[0]?.status === "working");
    })
  );
  // The Daemon restarts with the Turn in flight: it ends Interrupted, and the session Needs You.
  await run(
    engineLayer({ filename, fakes, drivers: [makeFakeDriver("claude")] }),
    Effect.gen(function* () {
      const record = (yield* waitFor(
        (m) => m.sessions.get(s)?.session.state === "needs-you"
      )).sessions.get(s)!;

      const turn = record.turns[0]!;
      expect(turn.status).toBe("interrupted");

      yield* dispatch(
        Command.cases.AcceptTurns.make({
          sessionId: s,
          throughTurnId: turn.id,
          revertLaterTurns: false,
        })
      );

      const refused = yield* Effect.flip(dispatch(Command.cases.Continue.make({ sessionId: s })));
      expect(refused).toMatchObject({
        reason: "the Interrupted Turn is accepted; send a new Turn instead",
      });
    })
  );
});

// Finding 5 (ENG-492): a chunk that cannot be decoded used to leave the Host feed hanging.
test("a Host stream decode defect reaches both live and cached subscribers", async () => {
  await run(
    engineLayer({ filename: join(tempDir(), "state.sqlite"), fakes: makeFakes(), drivers: [] }),
    Effect.gen(function* () {
      const engine = yield* Engine;
      const liveReady = yield* Deferred.make<void>();
      const cachedReady = yield* Deferred.make<void>();

      const invalidChunk = Stream.fromEffect(
        Deferred.await(cachedReady).pipe(
          Effect.andThen(Schema.decodeUnknownEffect(HostStreamItem)(null)),
          Effect.orDie
        )
      );

      let opens = 0;

      const subscribeHost = ({ afterSequence }: typeof SubscribeHost.payloadSchema.Type) => {
        opens++;

        return engine
          .subscribeHost(afterSequence)
          .pipe(Stream.take(2), Stream.concat(invalidChunk));
      };

      // SAFETY: openHostFeed uses only subscribeHost.
      const client = Object.assign(Object.create(null) as DaemonClient, { subscribeHost });
      const feed = yield* openHostFeed({ next: () => Effect.succeed({ epoch: 1, client }) });

      const subscribe = (ready: Deferred.Deferred<void>) =>
        feed.stream.pipe(
          Stream.tap((item) =>
            HostStreamItem.guards.Synchronized(item)
              ? Deferred.succeed(ready, undefined)
              : Effect.void
          ),
          Stream.runDrain,
          Effect.exit,
          Effect.forkScoped
        );

      const live = yield* subscribe(liveReady);
      yield* Deferred.await(liveReady);
      const cached = yield* subscribe(cachedReady);

      const exits = yield* Effect.all([Fiber.join(live), Fiber.join(cached)]).pipe(
        Effect.timeout("1 second")
      );

      const [liveDefect, cachedDefect] = exits.map((exit) =>
        Exit.isFailure(exit) ? Cause.squash(exit.cause) : undefined
      );

      expect(liveDefect).toBeInstanceOf(Schema.SchemaError);
      expect(cachedDefect).toBe(liveDefect);
      expect(opens).toBe(1);
    })
  );
});

const stoppedSession = SessionId.make("s1");

const recordLateReply = Effect.fnUntraced(function* (
  harness: FakeHarnessSession,
  turnId: TurnId,
  id: string
) {
  const store = yield* EventStore;
  const before = (yield* store.model).sessions.get(stoppedSession);
  const reply = TurnItem.cases.AssistantMessage.make({ id, text: "Finished writing after Stop" });
  const committed = yield* store.subscribe({ sessionId: stoppedSession });
  harness.emit(HarnessEvent.ItemCompleted({ turnId, item: reply }));

  const envelope = yield* committed.pipe(
    Stream.filter(LiveItem.$is("Event")),
    Stream.map((item) => item.envelope),
    Stream.filter(
      ({ event }) => DomainEvent.guards.TurnItemCompleted(event) && event.item.id === id
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow)
  );

  expect(envelope.event).toMatchObject({ turnId, item: reply });
  expect((yield* store.model).sessions.get(stoppedSession)).toEqual(before);

  const items = yield* store.readTurnItems({ turnIds: [turnId], upTo: envelope.sequence });
  expect(items.get(turnId)).toContainEqual(reply);
});

const stoppedTrace = (driver: ReturnType<typeof makeFakeDriver>) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;
    const commands: Record<string, { device: string; command: Command }> = {};

    const send = (command: Command, label?: string) => {
      const commandId = cid(label);
      commands[commandId] = { device: "mac", command };

      return engine.dispatch({ commandId, command, deviceLabel: "mac" });
    };

    yield* send(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
    const workspaceId = [...(yield* store.model).workspaces.keys()][0]!;
    yield* send(
      Command.cases.StartSession.make({
        sessionId: stoppedSession,
        workspaceId,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Start work",
        attachments: [],
      }),
      "setup-s1"
    );
    yield* waitForModel((m) => m.sessions.get(stoppedSession)?.session.state === "working");
    const harness = driver.latest(stoppedSession)!;
    const turnId = harness.turns[0]!.turnId;
    yield* send(Command.cases.Interrupt.make({ sessionId: stoppedSession }));

    const stopped = yield* waitForModel(
      (m) => m.sessions.get(stoppedSession)?.session.state === "idle"
    );

    expect(stopped.sessions.get(stoppedSession)?.turns[0]?.status).toBe("interrupted");
    yield* Effect.scoped(recordLateReply(harness, turnId, "late-idle"));

    yield* send(
      Command.cases.SendTurn.make({
        sessionId: stoppedSession,
        prompt: "Next work",
        attachments: [],
      })
    );

    const next = yield* waitForModel(
      (m) => m.sessions.get(stoppedSession)?.session.state === "working"
    );

    const live = driver.latest(stoppedSession)!;
    live.emit(
      HarnessEvent.ApprovalRequested({
        turnId: next.sessions.get(stoppedSession)!.turns.at(-1)!.id,
        requestId: RequestId.make("next-request"),
        kind: "command",
        title: "Run the next command",
        detail: null,
        options: [],
      })
    );
    const pending = yield* waitForModel((m) => m.sessions.get(stoppedSession)?.pending.size === 1);
    expect(pending.sessions.get(stoppedSession)?.session.state).toBe("needs-you");
    yield* Effect.scoped(recordLateReply(live, turnId, "late-after-next"));

    const upTo = (yield* store.model).sequence;
    const log = yield* store.readEvents({ sessionId: stoppedSession, after: 0, upTo });

    return { log: log.map(abstractEvent), commands, restarts: [] };
  });

// Finding 7 (ENG-1266): committed late replies still belong to the stopped Turn.
test("trace replay handles late Harness items after a confirmed Stop (ENG-1266)", async () => {
  const driver = makeFakeDriver("codex", { onInterrupt: confirms });

  const trace = await run(
    engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [driver],
    }),
    stoppedTrace(driver)
  );

  const items = toUnits(trace).units.filter((unit) => unit.label === "s1 HItem");
  expect(items.flatMap((unit) => unit.events.map((event) => event.kind))).toEqual([
    "ItemCompleted(1)",
    "ItemCompleted(1)",
  ]);

  const spec = resolve(import.meta.dir, "../../../../packages/spec");
  const dir = mkdtempSync(join(spec, ".finding7-"));

  try {
    const path = join(dir, "finding7_replay.qnt");
    writeFileSync(path, toQuint("finding7_replay", trace));

    const quint = Bun.spawn(
      [
        process.execPath,
        "run",
        "quint",
        "test",
        path,
        "--match=replayTest",
        "--backend=typescript",
      ],
      { cwd: spec, stdout: "pipe", stderr: "pipe", timeout: 90_000 }
    );

    const [exit, stdout, stderr] = await Promise.all([
      quint.exited,
      new Response(quint.stdout).text(),
      new Response(quint.stderr).text(),
    ]);

    expect(exit, stdout + stderr).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);

// Finding 8 (ENG-1320): an exported settlement carries the context it was decided under.
test("a settlement in an exported Constellation trace replays with its context (ENG-1320)", async () => {
  const planned = decideConstellation(
    undefined,
    ConstellationCommand.cases.Plan.make({
      constellationId: CID,
      start: { name: "finding8", workspaceId: WS, leadSessionId: LEAD },
      operations: [PlanOperation.cases.Add.make({ task: task(A) })],
    }),
    ctx()
  );

  let record = foldDecision(undefined, planned.events);
  const batches = [traceBatch(planned.events)];

  const commit = (command: ConstellationCommand, context: ConstellationContext) => {
    const decision = decideConstellation(record, command, context);
    expect(decision.rejection).toBeNull();
    record = foldDecision(record, decision.events);
    batches.push(traceBatch(decision.events, true, context.offlineSessionIds));
  };

  commit(
    ConstellationCommand.cases.Dispatch.make({ constellationId: CID }),
    ctx({ attempts: [draft()] })
  );

  const attempt = record.graph.attempts[0]!;

  commit(
    ConstellationCommand.cases.Review.make({
      constellationId: CID,
      attemptId: attempt.id,
      revision: attempt.revision,
      action: ReviewAction.cases.Stop.make({ reason: "Host is Offline" }),
    }),
    ctx({ offlineSessionIds: new Set([attempt.sessionId]) })
  );

  const spec = resolve(import.meta.dir, "../../../../packages/spec");
  const dir = mkdtempSync(join(tmpdir(), "polaris-finding8-"));

  try {
    const file = join(dir, "finding8.json");
    writeFileSync(file, traceJson(batches));

    const replay = Bun.spawn(
      [process.execPath, join(spec, "scripts/replay-constellation.ts"), file],
      { cwd: spec, stdout: "pipe", stderr: "pipe", timeout: 90_000 }
    );

    const [exit, stdout, stderr] = await Promise.all([
      replay.exited,
      new Response(replay.stdout).text(),
      new Response(replay.stderr).text(),
    ]);

    expect(exit, stdout + stderr).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
