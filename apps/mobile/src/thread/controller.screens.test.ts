import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Effect } from "effect";
import { openThread } from "./controller.ts";
import { ended, makeFakeHost, sessionId, snapshot, stateChanged, turn } from "./daemon.testing.ts";
import { daemonThreadSource } from "./source.ts";
import { makeThreadRegistry } from "./threads.ts";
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
