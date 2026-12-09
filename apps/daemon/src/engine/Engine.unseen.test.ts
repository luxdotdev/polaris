import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  type Capability,
  Command,
  DomainEvent,
  type HostStreamItem,
  Sequence,
  SessionId,
  SessionPlacement,
  type SessionStreamItem,
  type SessionSummary,
  TurnId,
} from "@polaris/protocol";
import { Effect, Fiber, type Layer, Predicate, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { foldSession, patchTurn } from "../store/model.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "./testing.ts";

type Env = Engine | EventStore;

const run = <A, E>(layer: Layer.Layer<Env>, program: Effect.Effect<A, E, Env>) =>
  Effect.runPromise(program.pipe(Effect.provide(layer)));

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const s = SessionId.make("s-unseen");

const storeModel = Effect.flatMap(EventStore, (store) => store.model);

const markSeen = dispatch(Command.cases.MarkSessionSeen.make({ sessionId: s }));

const unseenOf = Effect.map(storeModel, (m) => m.sessions.get(s)?.unseenSince);

const layerAt = (filename: string) =>
  engineLayer({
    filename,
    fakes: makeFakes(),
    drivers: [makeFakeDriver("claude", { onTurn: completesTurns("c-unseen") })],
  });

/** A session whose first Turn has ended. */
const finishedSession = Effect.gen(function* () {
  yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
  const model = yield* waitFor((m) => m.workspaces.size > 0);
  const workspace = [...model.workspaces.values()][0]!;

  yield* dispatch(
    Command.cases.StartSession.make({
      sessionId: s,
      workspaceId: workspace.id,
      harness: "claude",
      placement: SessionPlacement.cases.InPlace.make({}),
      permissionMode: "supervised",
      model: null,
      effort: null,
      prompt: "Tidy the README",
      attachments: [],
    })
  );

  return yield* waitFor((m) => m.sessions.get(s)?.session.state === "idle");
});

const snapshotSummary = (capabilities: ReadonlyArray<Capability>) =>
  Effect.flatMap(Engine, (engine) =>
    engine.subscribeHost(null, { capabilities }).pipe(Stream.take(1), Stream.runCollect)
  ).pipe(
    Effect.map((items): SessionSummary | undefined => {
      const first = items[0];

      return Predicate.isTagged(first, "Snapshot")
        ? first.sessions.find((summary) => summary.session.id === s)
        : undefined;
    })
  );

const rename = dispatch(Command.cases.RenameSession.make({ sessionId: s, title: "Renamed" }));

/** The event tags a feed carries up to the rename every test ends on. */
const tagsUntilRenamed = <E>(feed: Stream.Stream<HostStreamItem | SessionStreamItem, E>) =>
  feed.pipe(
    Stream.map((item) => (Predicate.isTagged(item, "Event") ? item.envelope.event._tag : null)),
    Stream.takeUntil((tag) => tag === "SessionRenamed"),
    Stream.runCollect,
    Effect.timeout("5 seconds")
  );

describe("Unseen (ADR 0140)", () => {
  test("a finished Turn leaves the session Unseen until marked seen, across a restart", async () => {
    const filename = join(tempDir(), "state.sqlite");

    await run(
      layerAt(filename),
      Effect.gen(function* () {
        const idle = yield* finishedSession;
        const record = idle.sessions.get(s)!;
        const ended = record.turns.at(-1)!.endedAt;

        // Unseen is not a Session State: the session is Idle and Unseen at once.
        expect(record.session.state).toBe("idle");
        expect(record.unseenSince).toBe(ended!);
      })
    );

    await run(
      layerAt(filename),
      Effect.gen(function* () {
        expect(yield* unseenOf).not.toBeUndefined();
        const before = (yield* storeModel).sessions.get(s)!.session.updatedAt;

        yield* markSeen;
        const seen = yield* waitFor((m) => m.sessions.get(s)?.unseenSince === undefined);

        // Seeing a session doesn't reorder lists sorted by when it last changed.
        expect(seen.sessions.get(s)!.session.updatedAt).toBe(before);
      })
    );

    await run(
      layerAt(filename),
      Effect.gen(function* () {
        expect(yield* unseenOf).toBeUndefined();
      })
    );
  });

  test("marking a seen session seen commits nothing", async () => {
    await run(
      layerAt(join(tempDir(), "state.sqlite")),
      Effect.gen(function* () {
        yield* finishedSession;
        yield* markSeen;
        yield* waitFor((m) => m.sessions.get(s)?.unseenSince === undefined);
        const sequence = (yield* storeModel).sequence;

        yield* markSeen;
        expect((yield* storeModel).sequence).toBe(sequence);
      })
    );
  });

  test("the Host snapshot carries unseenSince only to Clients that announced session.unseen", async () => {
    await run(
      layerAt(join(tempDir(), "state.sqlite")),
      Effect.gen(function* () {
        const idle = yield* finishedSession;
        const since = idle.sessions.get(s)!.unseenSince!;

        expect((yield* snapshotSummary(["session.unseen"]))?.unseenSince).toBe(since);
        expect(yield* snapshotSummary([])).not.toHaveProperty("unseenSince");

        yield* markSeen;
        yield* waitFor((m) => m.sessions.get(s)?.unseenSince === undefined);
        expect((yield* snapshotSummary(["session.unseen"]))?.unseenSince).toBeNull();
      })
    );
  });

  test("marking an unknown session seen is refused", async () => {
    const outcome = await run(layerAt(join(tempDir(), "state.sqlite")), Effect.result(markSeen));

    expect(outcome._tag).toBe("Failure");
  });

  test("a Client without session.unseen is never sent SessionSeenChanged, live or replayed", async () => {
    const [live, replayed] = await run(
      layerAt(join(tempDir(), "state.sqlite")),
      Effect.gen(function* () {
        yield* finishedSession;
        const from = Sequence.make((yield* storeModel).sequence);
        const engine = yield* Engine;

        const host = (after: Sequence | null, capabilities: ReadonlyArray<Capability>) =>
          tagsUntilRenamed(engine.subscribeHost(after, { capabilities }));

        const session = (after: Sequence | null, capabilities: ReadonlyArray<Capability>) =>
          tagsUntilRenamed(
            engine.subscribeSession({
              sessionId: s,
              afterSequence: after,
              turnLimit: null,
              capabilities,
            })
          );

        const feeds = (after: Sequence | null) =>
          Effect.all(
            {
              newHost: host(after, ["session.unseen"]),
              newSession: session(after, ["session.unseen"]),
              oldHost: host(after, []),
              oldSession: session(after, []),
            },
            { concurrency: "unbounded" }
          );

        const watching = yield* Effect.forkChild(feeds(from));
        yield* Effect.sleep("50 millis");
        yield* markSeen;
        yield* rename;

        return [yield* Fiber.join(watching), yield* feeds(from)] as const;
      })
    );

    for (const { newHost, newSession, oldHost, oldSession } of [live, replayed]) {
      expect(newHost).toContain("SessionSeenChanged");
      expect(newSession).toContain("SessionSeenChanged");
      expect(oldHost).not.toContain("SessionSeenChanged");
      expect(oldSession).not.toContain("SessionSeenChanged");
      expect(oldHost).toContain("SessionRenamed");
    }
  });

  test("an idle compaction's Turn leaves Unseen as it was, Unseen or seen", async () => {
    const idle = await run(layerAt(join(tempDir(), "state.sqlite")), finishedSession);
    const record = idle.sessions.get(s)!;
    const last = record.turns.at(-1)!;
    const later = "2030-01-01T00:00:00.000Z";

    const compaction = patchTurn(last, {
      id: TurnId.make("t-compact"),
      index: last.index + 1,
      idleCompaction: true,
      status: "working",
      startedAt: later,
      endedAt: null,
    });

    const compacted = [
      DomainEvent.cases.TurnStarted.make({ turn: compaction }),
      DomainEvent.cases.TurnEnded.make({
        turn: patchTurn(compaction, { status: "completed", endedAt: later }),
      }),
    ];

    const seen = DomainEvent.cases.SessionSeenChanged.make({ sessionId: s, unseenSince: null });

    expect(foldSession(s, record, compacted, later)?.unseenSince).toBe(record.unseenSince);
    expect(foldSession(s, record, [seen, ...compacted], later)?.unseenSince).toBeUndefined();
  });
});
