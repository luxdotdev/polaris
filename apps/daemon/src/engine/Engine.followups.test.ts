/**
 * Engine behaviour added in ENG-194: prompts of Turns started outside Polaris,
 * live item progress, ApprovalWithdrawn, terminal hand-off (launch command,
 * following the TUI, the refreshed cursor), Forks in their own Worktree,
 * bounded live buffers, recent Turns in memory, and the upgrade hook.
 */
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  AgentSession,
  Command,
  DomainEvent,
  type HarnessKind,
  RequestId,
  SessionId,
  SessionPlacement,
  type SessionStreamItem,
  Turn,
  TurnId,
  TurnItem,
  type Workspace,
} from "@polaris/protocol";
import { Deferred, Duration, Effect, Fiber, type Layer, Predicate, Stream } from "effect";
import { handoffContributors } from "../service/upgrade.ts";
import { EventStore } from "../store/EventStore.ts";
import { LiveItem } from "../store/hub.ts";
import { RECENT_TURNS } from "../store/model.ts";
import { forkBranch } from "./decider.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  type FakeDriver,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

type Env = Engine | EventStore;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const sid = (s: string) => SessionId.make(s);

const dispatch = (command: Command, deviceLabel = "MacBook") =>
  Effect.flatMap(Engine, (engine) => engine.dispatch({ commandId: cid(), command, deviceLabel }));

const registerWorkspace = Effect.gen(function* () {
  const repo = fakeRepo();
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
  const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));

  return [...model.workspaces.values()].find((w) => w.path === repo)!;
});

const startSession = (
  workspace: Workspace,
  sessionId: SessionId,
  harness: HarnessKind = "claude",
  prompt = "Fix the flaky test"
) =>
  dispatch(
    Command.cases.StartSession.make({
      sessionId,
      workspaceId: workspace.id,
      harness,
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt,
      attachments: [],
    })
  );

const setup = (options: {
  drivers: ReadonlyArray<FakeDriver>;
  idleTimeout?: Duration.Input;
  subscriberCapacity?: number;
}) => {
  const fakes = makeFakes();
  const filename = join(tempDir(), "state.sqlite");
  const layer = engineLayer({ filename, fakes, ...options });

  return { fakes, filename, layer };
};

/** Collect a stream's items in the background. */
const collect = <E>(stream: Stream.Stream<SessionStreamItem, E>) =>
  Effect.gen(function* () {
    const items: Array<SessionStreamItem> = [];

    const fiber = yield* Stream.runForEach(stream, (item) =>
      Effect.sync(() => void items.push(item))
    ).pipe(Effect.forkChild);

    yield* waitUntil(() => items.some((i) => Predicate.isTagged(i, "Synchronized")));

    return { items, fiber };
  });

const eventTags = (items: ReadonlyArray<SessionStreamItem>) =>
  items.flatMap((i) => (Predicate.isTagged(i, "Event") ? [i.envelope.event._tag] : []));

describe("Turns started outside Polaris", () => {
  test("a Turn typed in a co-attached TUI is recorded with its prompt", async () => {
    const codex = makeFakeDriver("codex", { liveCoAttach: true, onTurn: completesTurns("x1") });
    const { layer } = setup({ drivers: [codex] });
    await run(
      layer,
      Effect.gen(function* () {
        const workspace = yield* registerWorkspace;
        const s = sid("s-tui-prompt");
        yield* startSession(workspace, s, "codex");
        yield* waitFor((m) => m.sessions.get(s)?.session.state === "idle");
        const tuiTurn = TurnId.make("turn-from-tui");
        codex
          .latest(s)!
          .emit(
            HarnessEvent.TurnStarted({ turnId: tuiTurn, prompt: "also update the docs" }),
            HarnessEvent.TurnEnded({ turnId: tuiTurn, status: "completed", error: null })
          );

        const model = yield* waitFor(
          (m) => m.sessions.get(s)?.turns.find((t) => t.id === tuiTurn)?.status === "completed"
        );

        const record = model.sessions.get(s)!;
        expect(record.turns.find((t) => t.id === tuiTurn)).toMatchObject({
          index: 1,
          prompt: "also update the docs",
        });
        expect(record.session.turnCount).toBe(2);
      })
    );
  });
});

describe("live item progress", () => {
  test("progress is live-only; one completion is persisted; late subscribers see running items", async () => {
    const codex = makeFakeDriver("codex");
    const { layer } = setup({ drivers: [codex] });
    await run(
      layer,
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        const workspace = yield* registerWorkspace;
        const s = sid("s-progress");
        yield* startSession(workspace, s, "codex");
        yield* waitUntil(
          () => codex.latest(s)?.turns.length === 1,
          undefined,
          "first Turn delivered"
        );
        const harness = codex.latest(s)!;
        const turnId = harness.turns[0]!.turnId;

        const running = TurnItem.cases.CommandExecution.make({
          id: "c1",
          command: "bun test",
          cwd: workspace.path,
          output: "",
          exitCode: null,
          status: "running",
        });

        const early = yield* collect(
          engine.subscribeSession({
            sessionId: s,
            afterSequence: null,
            turnLimit: null,
            liveItems: true,
          })
        );

        const legacy = yield* collect(
          engine.subscribeSession({ sessionId: s, afterSequence: null, turnLimit: null })
        );

        const before = (yield* store.model).sequence;
        harness.emit(
          HarnessEvent.ItemUpdated({ turnId, item: running }),
          HarnessEvent.ItemUpdated({
            turnId,
            item: TurnItem.cases.Plan.make({
              id: "p1",
              steps: [{ text: "test", status: "in-progress", detail: null }],
              explanation: null,
            }),
          })
        );
        yield* waitUntil(
          () => early.items.filter((i) => Predicate.isTagged(i, "ItemProgress")).length === 2
        );
        // Nothing was persisted for progress.
        expect((yield* store.model).sequence).toBe(before);

        // A Client that subscribes mid-Turn gets the running items right after Synchronized.
        const late = yield* collect(
          engine.subscribeSession({
            sessionId: s,
            afterSequence: null,
            turnLimit: null,
            liveItems: true,
          })
        );

        yield* waitUntil(
          () => late.items.filter((i) => Predicate.isTagged(i, "ItemProgress")).length === 2
        );
        const sync = late.items.findIndex((i) => Predicate.isTagged(i, "Synchronized"));
        expect(late.items[sync + 1]?._tag).toBe("ItemProgress");
        expect(late.items[sync + 1]).toMatchObject({ item: { id: "c1" } });

        harness.emit(
          HarnessEvent.ItemCompleted({
            turnId,
            item: { ...running, output: "17 pass", exitCode: 0, status: "completed" },
          }),
          HarnessEvent.TurnEnded({ turnId, status: "completed", error: null })
        );
        yield* waitFor((m) => m.sessions.get(s)?.session.state === "idle");
        yield* waitUntil(() => eventTags(early.items).includes("TurnEnded"));
        // A Client that didn't announce `session.live-items` never gets ItemProgress.
        yield* waitUntil(() => eventTags(legacy.items).includes("TurnEnded"));
        expect(legacy.items.some((i) => Predicate.isTagged(i, "ItemProgress"))).toBe(false);
        expect(eventTags(early.items).filter((t) => t === "TurnItemCompleted")).toHaveLength(1);

        // Progress of items that never completed is gone once the Turn ended.
        const after = yield* collect(
          engine.subscribeSession({
            sessionId: s,
            afterSequence: null,
            turnLimit: null,
            liveItems: true,
          })
        );

        yield* dispatch(
          Command.cases.RenameSession.make({ sessionId: s, title: "Progress marker" })
        );
        yield* waitUntil(() => eventTags(after.items).includes("SessionRenamed"));
        expect(after.items.some((i) => Predicate.isTagged(i, "ItemProgress"))).toBe(false);
        const snapshot = after.items[0]!;

        if (!Predicate.isTagged(snapshot, "Snapshot")) throw new Error("expected a snapshot");
        expect(snapshot.turns[0]!.items).toMatchObject([
          { ...running, output: "17 pass", exitCode: 0, status: "completed" },
        ]);

        for (const f of [early, legacy, late, after]) yield* Fiber.interrupt(f.fiber);
      })
    );
  });
});

describe("ApprovalWithdrawn", () => {
  test("a request the Harness withdraws is recorded as ApprovalWithdrawn", async () => {
    const codex = makeFakeDriver("codex");
    const { layer } = setup({ drivers: [codex] });
    await run(
      layer,
      Effect.gen(function* () {
        const store = yield* EventStore;
        const workspace = yield* registerWorkspace;
        const s = sid("s-withdrawn");
        yield* startSession(workspace, s, "codex");
        yield* waitUntil(
          () => codex.latest(s)?.turns.length === 1,
          undefined,
          "first Turn delivered"
        );
        const harness = codex.latest(s)!;
        const turnId = harness.turns[0]!.turnId;
        const requestId = RequestId.make("req-1");
        harness.emit(
          HarnessEvent.ApprovalRequested({
            turnId,
            requestId,
            kind: "command",
            title: "Run tests",
            detail: null,
            options: [],
          })
        );
        yield* waitFor((m) => m.sessions.get(s)?.session.state === "needs-you");
        harness.emit(HarnessEvent.ApprovalWithdrawn({ requestId }));
        const model = yield* waitFor((m) => m.sessions.get(s)?.session.state === "working");
        expect(model.sessions.get(s)!.pending.size).toBe(0);
        const events = yield* store.readEvents({ after: 0, upTo: model.sequence, sessionId: s });
        expect(events.map((e) => e.event._tag)).not.toContain("ApprovalResolved");
        expect(events.find((e) => Predicate.isTagged(e.event, "ApprovalWithdrawn"))?.event).toEqual(
          DomainEvent.cases.ApprovalWithdrawn.make({
            sessionId: s,
            requestId,
            withdrawnBy: "harness",
            reason: "The Harness withdrew the request",
          })
        );
        // The Turn ending withdraws what is still pending, the same way.
        harness.emit(
          HarnessEvent.ApprovalRequested({
            turnId,
            requestId: RequestId.make("req-2"),
            kind: "command",
            title: "Again",
            detail: null,
            options: [],
          })
        );
        yield* waitFor((m) => m.sessions.get(s)?.pending.size === 1);
        harness.emit(HarnessEvent.TurnEnded({ turnId, status: "completed", error: null }));
        const done = yield* waitFor((m) => m.sessions.get(s)?.session.state === "idle");
        const all = yield* store.readEvents({ after: 0, upTo: done.sequence, sessionId: s });
        expect(all.filter((e) => Predicate.isTagged(e.event, "ApprovalWithdrawn"))).toHaveLength(2);
        expect(done.sessions.get(s)!.pending.size).toBe(0);
      })
    );
  });
});

describe("terminal hand-off", () => {
  test("Clients get the launch command; Polaris follows the TUI and resumes from its cursor", async () => {
    const claude = makeFakeDriver("claude", { follow: true, onTurn: completesTurns("c1") });
    const { layer } = setup({ drivers: [claude] });
    await run(
      layer,
      Effect.gen(function* () {
        const engine = yield* Engine;
        const workspace = yield* registerWorkspace;
        const s = sid("s-follow");
        yield* startSession(workspace, s);
        yield* waitFor((m) => m.sessions.get(s)?.session.state === "idle");
        expect(yield* engine.terminalCommand(s)).toBeNull();
        yield* dispatch(Command.cases.OpenInTerminal.make({ sessionId: s }));
        yield* waitUntil(() => claude.sessions[0]!.closed);

        // The terminal reactor publishes the launch command before closing the Harness.
        const launch = yield* engine.terminalCommand(s);

        expect(launch).toMatchObject({
          argv: ["claude", "--resume", "new"],
          cwd: workspace.path,
          env: {},
        });

        // The user works in the TUI: a finished Turn, a new native session, and a Turn
        // still open when they hand the session back.
        const t1 = TurnId.make("tui-1");
        const t2 = TurnId.make("tui-2");
        claude.follow.emit(
          s,
          HarnessEvent.TurnStarted({ turnId: t1, prompt: "rename the helper" }),
          HarnessEvent.ItemCompleted({
            turnId: t1,
            item: TurnItem.cases.AssistantMessage.make({ id: "a1", text: "Renamed." }),
          }),
          HarnessEvent.TurnEnded({ turnId: t1, status: "completed", error: null }),
          HarnessEvent.CursorAssigned({ cursor: "c2" }),
          HarnessEvent.TurnStarted({ turnId: t2, prompt: "now the tests" })
        );

        const during = yield* waitFor(
          (m) => m.sessions.get(s)?.turns.some((t) => t.id === t2) === true
        );

        expect(during.sessions.get(s)!.session.state).toBe("in-terminal");
        expect(during.sessions.get(s)!.turns.find((t) => t.id === t1)).toMatchObject({
          prompt: "rename the helper",
          status: "completed",
        });

        yield* dispatch(Command.cases.ReturnFromTerminal.make({ sessionId: s }));
        const back = yield* waitFor((m) => m.sessions.get(s)?.session.state === "idle");
        yield* waitUntil(
          () => claude.sessions.length === 2,
          undefined,
          "Harness reopened after terminal hand-off"
        );
        expect(claude.follow.released).toEqual([s]);
        expect(yield* engine.terminalCommand(s)).toBeNull();
        const record = back.sessions.get(s)!;
        expect(record.session.harnessCursor).toBe("c2");
        expect(record.turns.find((t) => t.id === t2)?.status).toBe("interrupted");
        // The Harness resumes the TUI's latest native session.
        expect(claude.sessions).toHaveLength(2);
        expect(claude.sessions[1]!.options.resumeCursor).toBe("c2");
      })
    );
  });
});

describe("Fork", () => {
  test("a Fork gets its own Worktree at the checkpoint and a fresh Harness with context", async () => {
    const claude = makeFakeDriver("claude", { onTurn: completesTurns("parent-cursor") });
    const codex = makeFakeDriver("codex", { onTurn: completesTurns("fork-thread") });
    const { layer, fakes } = setup({ drivers: [claude, codex] });
    await run(
      layer,
      Effect.gen(function* () {
        const workspace = yield* registerWorkspace;
        const parent = sid("s-fork-parent");
        yield* startSession(workspace, parent);
        const model = yield* waitFor((m) => m.sessions.get(parent)?.session.state === "idle");
        const turn = model.sessions.get(parent)!.turns[0]!;
        expect(turn.checkpointAfter).not.toBeNull();

        const child = sid("s-fork-child");
        yield* dispatch(
          Command.cases.ForkSession.make({
            sessionId: child,
            fromSessionId: parent,
            fromTurnId: turn.id,
            harness: "codex",
            model: null,
            effort: null,
          })
        );
        const branch = forkBranch(child);
        expect(branch).toMatch(/^polaris\/fork-[0-9a-f]{8}$/);
        const path = join(workspace.worktreeRoot, branch);

        const forked = yield* waitFor((m) =>
          [...m.worktrees.values()].some((w) => w.path === path)
        );

        expect(forked.sessions.get(child)!.session).toMatchObject({
          cwd: path,
          state: "dormant",
          harnessCursor: null,
          parentSessionId: parent,
          forkedFromTurnId: turn.id,
        });
        expect(fakes.worktreeCalls).toContainEqual({
          op: "create",
          path,
          detail: { branch, baseRef: turn.checkpointAfter },
        });
        const worktree = [...forked.worktrees.values()].find((w) => w.path === path)!;
        expect(worktree).toMatchObject({ branch, createdBySessionId: child });

        yield* dispatch(
          Command.cases.SendTurn.make({
            sessionId: child,
            prompt: "Try it with a retry instead",
            attachments: [],
          })
        );
        const after = yield* waitFor((m) => m.sessions.get(child)?.session.state === "idle");
        const harness = codex.latest(child)!;
        expect(harness.options).toMatchObject({ cwd: path, resumeCursor: null });
        const sent = harness.turns[0]!.prompt;
        expect(sent).toStartWith("[Context from Polaris]");
        expect(sent).toContain("User: Fix the flaky test");
        expect(sent).toContain("Assistant: re: Fix the flaky test");
        expect(sent).toContain("new git worktree");
        expect(sent).toEndWith("Try it with a retry instead");
        // The Turn shows what the user typed; only the Harness got the context.
        expect(after.sessions.get(child)!.turns[0]!.prompt).toBe("Try it with a retry instead");

        // Later Turns resume the Fork's own cursor and get no preamble.
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: child, prompt: "and more", attachments: [] })
        );
        yield* waitFor((m) => m.sessions.get(child)?.turns.length === 2);
        yield* waitUntil(() => harness.turns.length === 2);
        expect(harness.turns[1]!.prompt).toBe("and more");
      })
    );
  });
});

describe("bounded buffers", () => {
  test("a stalled subscriber is dropped instead of growing memory, and resumes without gaps", async () => {
    const sent = Deferred.makeUnsafe<TurnId>();

    const codex = makeFakeDriver("codex", {
      onTurn: ({ turnId }) => {
        Deferred.doneUnsafe(sent, Effect.succeed(turnId));

        return [];
      },
    });

    const capacity = 16;
    const deltaLimit = capacity / 2;
    const { layer } = setup({ drivers: [codex], subscriberCapacity: capacity });

    const guard = (message: string) =>
      Effect.timeoutOrElse({
        duration: "15 seconds",
        orElse: () => Effect.die(new Error(message)),
      });

    await run(
      layer,
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        const workspace = yield* registerWorkspace;
        const sessionId = sid("s-stalled");
        yield* startSession(workspace, sessionId, "codex");
        const turnId = yield* Deferred.await(sent).pipe(guard("The Harness did not get the Turn"));

        const synchronized = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const items: Array<SessionStreamItem> = [];

        const subscriber = yield* Stream.runForEach(
          engine.subscribeSession({ sessionId, afterSequence: null, turnLimit: null }),
          (item) =>
            Effect.gen(function* () {
              items.push(item);

              if (Predicate.isTagged(item, "Synchronized")) {
                yield* Deferred.succeed(synchronized, undefined);
                yield* Deferred.await(release);
              }
            })
        ).pipe(Effect.forkChild);

        yield* Deferred.await(synchronized).pipe(guard("The initial stream did not synchronize"));

        // Publish at the store boundary: the subscriber stays parked for every offer.
        for (let i = 0; i <= capacity; i++) {
          yield* store.publishEphemeral(
            LiveItem.Delta({
              sessionId,
              turnId,
              itemId: "m0",
              field: "text",
              text: "x",
              subagentId: null,
            })
          );
        }

        // The writer publishes the whole committed batch before acknowledging it.
        const committed = yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed(
              Array.from({ length: capacity + 1 }, (_, i) =>
                DomainEvent.cases.TurnItemCompleted.make({
                  sessionId,
                  turnId,
                  item: TurnItem.cases.AssistantMessage.make({ id: `m${i}`, text: `${i}` }),
                  subagentId: null,
                })
              )
            ),
        });

        if (!Predicate.isTagged(committed, "Committed")) throw new Error("Expected a commit");
        const expected = committed.envelopes.map((envelope) => envelope.sequence);
        expect(expected).toHaveLength(capacity + 1);

        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(subscriber).pipe(guard("The overflowed stream did not drain and end"));

        expect(items.slice(0, 2).map((item) => item._tag)).toEqual(["Snapshot", "Synchronized"]);
        const drained = items.slice(2);
        expect(drained).toHaveLength(capacity);
        expect(drained.filter((item) => Predicate.isTagged(item, "Delta"))).toHaveLength(
          deltaLimit
        );

        const seen = drained.flatMap((item) =>
          Predicate.isTagged(item, "Event") ? [item.envelope.sequence] : []
        );

        expect(seen).toEqual(expected.slice(0, capacity - deltaLimit));

        const resumed = yield* engine
          .subscribeSession({ sessionId, afterSequence: seen.at(-1)!, turnLimit: null })
          .pipe(
            Stream.takeUntil((item) => Predicate.isTagged(item, "Synchronized")),
            Stream.runCollect,
            guard("The resumed stream did not synchronize")
          );

        expect(resumed.at(-1)?._tag).toBe("Synchronized");

        const replayed = resumed.flatMap((item) =>
          Predicate.isTagged(item, "Event") ? [item.envelope.sequence] : []
        );

        expect([...seen, ...replayed]).toEqual(expected);
      })
    );
  }, 60_000);
});

describe("recent Turns in memory", () => {
  test("the model keeps the last Turns; snapshots and Forks reach older ones in SQL", async () => {
    const claude = makeFakeDriver("claude");
    const codex = makeFakeDriver("codex");
    const { layer } = setup({ drivers: [claude, codex] });
    const total = RECENT_TURNS + 8;
    await run(
      layer,
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        const workspace = yield* registerWorkspace;
        const s = sid("s-long");
        const at = new Date().toISOString();

        const turnAt = (index: number) =>
          new Turn({
            id: TurnId.make(`turn-${index}`),
            sessionId: s,
            index,
            prompt: `prompt ${index}`,
            attachments: [],
            model: null,
            effort: null,
            status: "completed",
            checkpointBefore: null,
            checkpointAfter: null,
            startedAt: at,
            endedAt: at,
          });

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.SessionCreated.make({
                session: new AgentSession({
                  id: s,
                  workspaceId: workspace.id,
                  harness: "claude",
                  title: "Long",
                  cwd: workspace.path,
                  worktreeId: null,
                  state: "dormant",
                  permissionMode: "supervised",
                  model: null,
                  effort: null,
                  parentSessionId: null,
                  forkedFromTurnId: null,
                  harnessCursor: "cur",
                  turnCount: 0,
                  contextUsage: null,
                  lastError: null,
                  createdAt: at,
                  updatedAt: at,
                }),
              }),
              ...Array.from({ length: total }, (_, i) =>
                DomainEvent.cases.TurnEnded.make({ turn: turnAt(i) })
              ),
            ]),
        });
        const record = (yield* store.model).sessions.get(s)!;
        expect(record.turns).toHaveLength(RECENT_TURNS);
        expect(record.turns[0]!.index).toBe(total - RECENT_TURNS);
        expect(record.session.turnCount).toBe(total);

        const snapshotOf = (turnLimit: number | null) =>
          engine
            .subscribeSession({ sessionId: s, afterSequence: null, turnLimit })
            .pipe(Stream.take(1), Stream.runCollect);

        const [full] = yield* snapshotOf(null);

        if (!Predicate.isTagged(full, "Snapshot")) throw new Error("expected a snapshot");
        expect(full.turns.map((t) => t.turn.index)).toEqual(
          Array.from({ length: total }, (_, i) => i)
        );
        const [limited] = yield* snapshotOf(RECENT_TURNS + 3);

        if (!Predicate.isTagged(limited, "Snapshot")) throw new Error("expected a snapshot");
        expect(limited.turns.map((t) => t.turn.index)[0]).toBe(total - RECENT_TURNS - 3);

        // A new Turn gets the next index, not the in-memory count.
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: s, prompt: "next", attachments: [] })
        );
        const next = yield* waitFor((m) => m.sessions.get(s)?.session.turnCount === total + 1);
        expect(next.sessions.get(s)!.turns.at(-1)).toMatchObject({ index: total, prompt: "next" });
        expect(next.sessions.get(s)!.turns).toHaveLength(RECENT_TURNS);

        // Forking from a Turn no longer in memory still works.
        yield* dispatch(
          Command.cases.ForkSession.make({
            sessionId: sid("s-long-fork"),
            fromSessionId: s,
            fromTurnId: TurnId.make("turn-0"),
            harness: "codex",
            model: null,
            effort: null,
          })
        );
        const forked = yield* waitFor((m) => m.sessions.has(sid("s-long-fork")));
        expect(forked.sessions.get(sid("s-long-fork"))!.session.forkedFromTurnId).toBe(
          TurnId.make("turn-0")
        );
      })
    );
  });
});

describe("upgrade", () => {
  test("prepareForUpgrade closes in-process Harnesses per the recovery rule", async () => {
    const claude = makeFakeDriver("claude");
    const codex = makeFakeDriver("codex", { liveCoAttach: true });
    const { layer } = setup({ drivers: [claude, codex] });
    await run(
      layer,
      Effect.gen(function* () {
        const engine = yield* Engine;
        const workspace = yield* registerWorkspace;
        const busy = sid("s-up-busy");
        const idle = sid("s-up-idle");
        const remote = sid("s-up-codex");
        yield* startSession(workspace, busy);
        yield* startSession(workspace, idle);
        yield* startSession(workspace, remote, "codex");
        yield* waitUntil(
          () =>
            [claude.latest(busy), claude.latest(idle), codex.latest(remote)].every(
              (h) => h?.turns.length === 1
            ),
          undefined,
          "all three first Turns delivered"
        );
        const idleHarness = claude.latest(idle)!;
        const idleTurn = idleHarness.turns[0]!.turnId;
        idleHarness.emit(
          HarnessEvent.CursorAssigned({ cursor: "idle-cursor" }),
          HarnessEvent.TurnEnded({ turnId: idleTurn, status: "completed", error: null })
        );
        const busyHarness = claude.latest(busy)!;
        busyHarness.emit(
          HarnessEvent.CursorAssigned({ cursor: "busy-cursor" }),
          HarnessEvent.ApprovalRequested({
            turnId: busyHarness.turns[0]!.turnId,
            requestId: RequestId.make("req-up"),
            kind: "command",
            title: "Run",
            detail: null,
            options: [],
          })
        );
        yield* waitFor(
          (m) =>
            m.sessions.get(idle)?.session.state === "idle" &&
            m.sessions.get(busy)?.session.state === "needs-you"
        );

        yield* engine.prepareForUpgrade;
        const model = yield* EventStore.pipe(Effect.flatMap((store) => store.model));
        const b = model.sessions.get(busy)!;
        expect(b.session.state).toBe("needs-you");
        expect(b.turns[0]!.status).toBe("interrupted");
        expect(b.pending.size).toBe(0);
        expect(model.sessions.get(idle)!.session.state).toBe("dormant");
        expect(busyHarness.closed).toBe(true);
        expect(idleHarness.closed).toBe(true);
        // Codex lives in the shared app-server, which outlives the Daemon.
        expect(model.sessions.get(remote)!.session.state).toBe("working");
        expect(codex.latest(remote)!.closed).toBe(false);

        // They resume afterwards: Continue for the interrupted Turn, a new Turn for the other.
        yield* dispatch(Command.cases.Continue.make({ sessionId: busy }));
        yield* waitUntil(
          () => claude.sessions.filter((x) => x.options.sessionId === busy).length === 2
        );
        expect(claude.latest(busy)!.options.resumeCursor).toBe("busy-cursor");
        yield* dispatch(
          Command.cases.SendTurn.make({ sessionId: idle, prompt: "go on", attachments: [] })
        );
        yield* waitUntil(
          () => claude.sessions.filter((x) => x.options.sessionId === idle).length === 2
        );
        expect(claude.latest(idle)!.options.resumeCursor).toBe("idle-cursor");
      })
    );
  });

  test("the engine registers an upgrade hand-off contributor that runs prepareForUpgrade", async () => {
    const claude = makeFakeDriver("claude", { onTurn: completesTurns("c1") });
    const codex = makeFakeDriver("codex", { liveCoAttach: true, onTurn: completesTurns("x1") });
    const { layer } = setup({ drivers: [claude, codex] });
    const engineContributors = () => handoffContributors().filter((c) => c.name === "engine");
    const baseline = engineContributors();
    await run(
      layer,
      Effect.gen(function* () {
        const workspace = yield* registerWorkspace;
        const inProcess = sid("s-handoff-claude");
        const shared = sid("s-handoff-codex");
        yield* startSession(workspace, inProcess);
        yield* startSession(workspace, shared, "codex");
        yield* waitFor(
          (m) =>
            m.sessions.get(inProcess)?.session.state === "idle" &&
            m.sessions.get(shared)?.session.state === "idle"
        );

        const contributors = engineContributors().filter(
          (contributor) => !baseline.includes(contributor)
        );

        expect(contributors).toHaveLength(1);
        const contributor = contributors[0]!;
        expect(yield* contributor.collect()).toEqual({ fds: {}, children: {} });
        yield* contributor.beforeExec!;

        const model = yield* EventStore.pipe(Effect.flatMap((store) => store.model));
        expect(model.sessions.get(inProcess)!.session.state).toBe("dormant");
        expect(claude.latest(inProcess)!.closed).toBe(true);
        expect(model.sessions.get(shared)!.session.state).toBe("idle");
        expect(codex.latest(shared)!.closed).toBe(false);
      })
    );
    // Registered for the engine's lifetime only.
    expect(engineContributors()).toEqual(baseline);
  });
});
