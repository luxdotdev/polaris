/**
 * A message's text so far reaches a Client that subscribes mid-message (ENG-1508): right after
 * `Synchronized` at offset 0, then each live piece at its offset, so nothing doubles or is lost.
 */
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  applyLiveDelta,
  type Capability,
  Command,
  Sequence,
  SessionId,
  SessionPlacement,
  type SessionStreamItem,
  TurnItem,
} from "@polaris/protocol";
import { Effect, Fiber, Predicate, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { Engine } from "./Engine.ts";
import {
  cid,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
  waitUntil,
} from "./testing.ts";

const LIVE_TEXT: ReadonlyArray<Capability> = ["session.live-text"];

const run = <A, E>(program: Effect.Effect<A, E, Engine | EventStore>) => {
  const codex = makeFakeDriver("codex");

  const layer = engineLayer({
    filename: join(tempDir(), "state.sqlite"),
    fakes: makeFakes(),
    drivers: [codex],
  });

  return { codex, done: Effect.runPromise(program.pipe(Effect.provide(layer))) };
};

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

/** A working codex session in a fresh Workspace. */
const working = (sessionId: SessionId) =>
  Effect.gen(function* () {
    const repo = fakeRepo();
    yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
    const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
    const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;

    yield* dispatch(
      Command.cases.StartSession.make({
        sessionId,
        workspaceId: workspace.id,
        harness: "codex",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Write it",
        attachments: [],
      })
    );
    yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
  });

const subscribe = (
  sessionId: SessionId,
  capabilities: ReadonlyArray<Capability>,
  afterSequence: Sequence | null = null
) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const items: Array<SessionStreamItem> = [];

    const stream = engine.subscribeSession({
      sessionId,
      afterSequence,
      turnLimit: null,
      liveItems: true,
      capabilities,
    });

    const fiber = yield* Stream.runForEach(stream, (item) =>
      Effect.sync(() => void items.push(item))
    ).pipe(Effect.forkChild);

    yield* waitUntil(() => items.some((i) => Predicate.isTagged(i, "Synchronized")));

    return { items, fiber };
  });

const deltas = (items: ReadonlyArray<SessionStreamItem>) =>
  items.filter((i): i is Extract<SessionStreamItem, { _tag: "Delta" }> =>
    Predicate.isTagged(i, "Delta")
  );

/** The message's live text as a Client folds the Deltas it was sent. */
const folded = (items: ReadonlyArray<SessionStreamItem>, itemId: string) =>
  deltas(items)
    .filter((d) => d.itemId === itemId)
    .reduce((text, d) => applyLiveDelta(text, d.offset, d.text), "");

const afterSynchronized = (items: ReadonlyArray<SessionStreamItem>) =>
  items.slice(items.findIndex((i) => Predicate.isTagged(i, "Synchronized")) + 1);

describe("a message's text so far on a late subscribe", () => {
  test("is sent at offset 0 after Synchronized, from a snapshot or a replay, and never doubles", async () => {
    const s = SessionId.make("s-live-text");

    const { codex, done } = run(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* working(s);
        const harness = codex.latest(s)!;
        const turnId = harness.turns[0]!.turnId;
        const early = yield* subscribe(s, LIVE_TEXT);

        const piece = (text: string) =>
          HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text });

        harness.emit(piece("Hello "), piece("wor"));
        yield* waitUntil(() => deltas(early.items).length === 2);

        const fresh = yield* subscribe(s, LIVE_TEXT);
        const sequence = Sequence.make((yield* store.model).sequence);

        const replayed = yield* subscribe(s, LIVE_TEXT, sequence);
        const legacy = yield* subscribe(s, []);

        for (const late of [fresh, replayed])
          expect(deltas(afterSynchronized(late.items))[0]).toMatchObject({
            itemId: "m1",
            offset: 0,
            text: "Hello wor",
          });

        // A Client without `session.live-text` is sent no text so far.
        expect(deltas(legacy.items)).toEqual([]);

        harness.emit(piece("ld"));
        yield* waitUntil(() =>
          [fresh, replayed].every((l) => folded(l.items, "m1") === "Hello world")
        );
        expect(folded(early.items, "m1")).toBe("Hello world");

        for (const f of [early, fresh, replayed, legacy]) yield* Fiber.interrupt(f.fiber);
      })
    );

    await done;
  });

  test("a long message comes back whole, and a completed one isn't resent", async () => {
    const s = SessionId.make("s-live-text-long");
    const chunk = "x".repeat(1_000);

    const { codex, done } = run(
      Effect.gen(function* () {
        yield* working(s);
        const harness = codex.latest(s)!;
        const turnId = harness.turns[0]!.turnId;

        const piece = (text: string) =>
          HarnessEvent.ItemDelta({ turnId, itemId: "m1", field: "text", text });

        const early = yield* subscribe(s, LIVE_TEXT);

        harness.emit(
          piece("THE-START "),
          ...Array.from({ length: 40 }, () => piece(chunk)),
          piece(" THE-END")
        );
        yield* waitUntil(() => folded(early.items, "m1").endsWith("THE-END"));

        const late = yield* subscribe(s, LIVE_TEXT);
        const whole = `THE-START ${chunk.repeat(40)} THE-END`;
        expect(deltas(afterSynchronized(late.items))[0]).toMatchObject({ offset: 0, text: whole });

        harness.emit(
          HarnessEvent.ItemCompleted({
            turnId,
            item: TurnItem.cases.AssistantMessage.make({ id: "m1", text: whole }),
          })
        );
        yield* waitUntil(() =>
          early.items.some(
            (i) =>
              Predicate.isTagged(i, "Event") &&
              Predicate.isTagged(i.envelope.event, "TurnItemCompleted")
          )
        );

        const after = yield* subscribe(s, LIVE_TEXT);
        expect(deltas(after.items)).toEqual([]);

        for (const f of [early, late, after]) yield* Fiber.interrupt(f.fiber);
      })
    );

    await done;
  });
});
