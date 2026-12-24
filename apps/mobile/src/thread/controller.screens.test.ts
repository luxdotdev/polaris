import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Effect } from "effect";
import { Command, CommandId } from "@polaris/protocol";
import { openThread, type ThreadController } from "./controller.ts";
import {
  ended,
  type FakeHost,
  makeFakeHost,
  sessionId,
  snapshot,
  started,
  stateChanged,
  turn,
} from "./daemon.testing.ts";
import { Handoff } from "./handoff.ts";
import { daemonThreadSource } from "./source.ts";
import { makeThreadRegistry, type ThreadRegistry } from "./threads.ts";
import { eventually } from "../waiting.testing.ts";
import { type TextStore, unsentStore } from "./unsentStore.ts";
import { until, WAITING_TEST_MS } from "./until.testing.ts";

setDefaultTimeout(WAITING_TEST_MS);

const ALL = new Set([
  "session.steer",
  "session.continuity",
  "review.risk-summary",
  "session.turn-paging",
]);

const working = turn(1, { status: "working", endedAt: null });

describe("the thread outlives its screen", () => {
  test("queued follow-ups survive the screen letting go and coming back", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeFakeHost();
          const registry = makeThreadRegistry();
          const source = daemonThreadSource({ live: host.live, capabilities: ALL });
          let opened = 0;

          const open = () => {
            opened++;

            return openThread(source, sessionId, { draftDelayMs: 10 });
          };

          const first = registry.acquire("h/s-1", open);
          yield* host.push(snapshot([{ turn: working }], { state: "working" }));
          yield* until(first!.controller, (s) => s.fold !== null);
          first!.controller.type("then rerun the tests");
          first!.controller.queue();
          first!.release();

          // A reconnect or a deliberate Back: the screen comes again for the same Host and session.
          const again = registry.acquire("h/s-1", null);
          expect(again?.controller.get().queued).toEqual([
            { text: "then rerun the tests", attachments: [] },
          ]);
          expect(again?.controller.get().fold).not.toBeNull();
          again!.release();

          yield* host.push(ended(2, turn(1)));
          yield* host.push(stateChanged(3, "idle"));
          yield* until(again!.controller, () => !again!.controller.busy());
          expect(host.commands.map((c) => c._tag)).toEqual(["SendTurn"]);

          // Nothing pending and no screen: closed, so the next screen opens a fresh one.
          expect(registry.acquire("h/s-1", null)).toBeNull();
          registry.acquire("h/s-1", open)?.release();
          expect(opened).toBe(2);
        })
      )
    ));
});

describe("a follow-up keeps its thread until it lands", () => {
  test("a follow-up whose answer is lost after the screen let go is still queued for retry", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeFakeHost();
          const registry = makeThreadRegistry();
          const source = daemonThreadSource({ live: host.live, capabilities: ALL });
          const open = () => openThread(source, sessionId, { draftDelayMs: 10 });

          const first = registry.acquire("h/s-1", open);
          yield* host.push(snapshot([{ turn: working }], { state: "working" }));
          yield* until(first!.controller, (s) => s.fold !== null);
          first!.controller.type("then rerun the tests");
          first!.controller.queue();
          first!.release();

          host.dropNextAnswer();
          yield* host.push(ended(2, turn(1)));
          yield* host.push(stateChanged(3, "idle"));
          yield* until(first!.controller, (s) => s.error !== null);

          const again = registry.acquire("h/s-1", null);
          expect(again?.controller).toBe(first!.controller);
          expect(again?.controller.get().queued).toEqual([
            { text: "then rerun the tests", attachments: [] },
          ]);
          again?.release();
        })
      )
    ));
});

/** The phone's store: what is on it outlives a registry, as it outlives the app. */
const phone = () => {
  const items = new Map<string, string>();

  const text: TextStore = {
    getItemAsync: async (key) => items.get(key) ?? null,
    setItemAsync: async (key, value) => void items.set(key, value),
    deleteItemAsync: async (key) => void items.delete(key),
  };

  const store = () => unsentStore(async () => text);

  return { items, store, launch: () => makeThreadRegistry(store()) };
};

describe("what New session leaves a fork's thread (ENG-1668)", () => {
  const prompt = {
    text: "run the tests",
    attachments: [],
    command: Command.cases.SendTurn.make({ sessionId, prompt: "run the tests", attachments: [] }),
    commandId: CommandId.make("sent-by-new-session"),
  };

  const withRegistry = (
    run: (
      host: FakeHost,
      registry: ThreadRegistry,
      open: () => ThreadController
    ) => Effect.Effect<void>
  ) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const host = yield* makeFakeHost();
          const source = daemonThreadSource({ live: host.live, capabilities: ALL });

          yield* run(host, makeThreadRegistry(), () => openThread(source, sessionId));
        })
      )
    );

  test("a prompt whose answer was lost can go again, under the id the Host may hold", () =>
    withRegistry((host, registry, open) =>
      Effect.gen(function* () {
        void registry.hand("attic/fork", Handoff.LostSend(prompt));
        const { controller } = registry.acquire("attic/fork", open)!;

        yield* host.push(snapshot([]));
        yield* until(controller, (s) => s.fold !== null);
        const [held] = controller.get().sends;

        expect([held?.text, held?.status]).toEqual(["run the tests", "failed"]);
        controller.sendAgain(held?.id ?? "");
        yield* until(controller, () => host.commands.length === 1);
        expect(host.commandIds).toEqual([prompt.commandId]);
      })
    ));

  test("a lost prompt survives a restart before its thread opens, and goes once under its id (ENG-1798)", () =>
    withRegistry((host, _registry, open) =>
      Effect.gen(function* () {
        const { items, store, launch } = phone();

        const kept = yield* Effect.promise(() =>
          launch().hand("attic/fork", Handoff.LostSend(prompt))
        );

        expect(kept).toBe(true);

        // The app restarts: another registry over what the phone kept.
        const restarted = launch();
        const { controller } = restarted.acquire("attic/fork", open)!;

        yield* host.push(snapshot([]));
        yield* until(controller, (s) => s.fold !== null && s.sends.length === 1);
        const [held] = controller.get().sends;

        expect([held?.text, held?.status]).toEqual(["run the tests", "failed"]);
        expect(yield* Effect.promise(() => store().load("attic/other"))).toBeNull();
        controller.sendAgain(held?.id ?? "");
        yield* until(controller, () => host.commands.length === 1);
        expect(host.commandIds).toEqual([prompt.commandId]);

        yield* host.push(started(2, turn(0, { prompt: "run the tests" })));
        yield* until(controller, (s) => s.sends.length === 0);
        yield* Effect.promise(() =>
          eventually("the kept prompt forgotten", () => items.size === 0)
        );
      })
    ));

  test("one the Host did run shows only as its Turn", () =>
    withRegistry((host, registry, open) =>
      Effect.gen(function* () {
        const { controller } = registry.acquire("attic/fork", open)!;

        yield* host.push(snapshot([{ turn: turn(0, { prompt: "run the tests" }) }]));
        yield* until(controller, (s) => s.fold !== null);
        // The thread was already open, from Sessions, when New session heard the answer was lost.
        void registry.hand("attic/fork", Handoff.LostSend(prompt));
        expect(controller.get().sends).toEqual([]);
      })
    ));

  test("why a prompt was refused is said in the fork's own thread, once, and nowhere else", () =>
    withRegistry((_host, registry, open) =>
      Effect.sync(() => {
        const elsewhere = registry.acquire("attic/other", open)!;

        void registry.hand(
          "attic/fork",
          Handoff.Notice({ text: "Couldn't send the prompt: busy." })
        );
        const fork = registry.acquire("attic/fork", open)!;

        expect(elsewhere.controller.get().error).toBeNull();
        expect(fork.controller.get().error).toBe("Couldn't send the prompt: busy.");
        fork.release();
        expect(registry.acquire("attic/fork", open)!.controller.get().error).toBeNull();
      })
    ));
});
