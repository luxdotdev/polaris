/**
 * Stop on a Harness server that closing a session doesn't stop (README.md, "Stop"): the Turn
 * stays in flight and blocks the next, until the Harness ends it or the user forces Stop.
 */
import { describe, expect, test } from "bun:test";
import { Command, CommandRejected } from "@polaris/protocol";
import { Duration, Effect } from "effect";
import {
  confirms,
  dispatch,
  force,
  GRACE,
  interrupt,
  layerOn,
  OTHER,
  run,
  S,
  send,
  session,
  tagsFor,
  working,
} from "./Engine.interrupt.testing.ts";
import { child, commandTask, setup, tighten, worker } from "./subagentBackground.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { type FakeDriver, makeFakeDriver, makeFakes, waitFor, waitUntil } from "./testing.ts";

const layerFor = (driver: FakeDriver, interruptGrace: Duration.Input = GRACE) =>
  layerOn(makeFakes(), driver, interruptGrace);

describe("Stop on a shared Harness server", () => {
  test("on a server that closing doesn't stop, the Turn stays in flight and blocks the next", async () => {
    const driver = makeFakeDriver("codex", { sharedServer: () => true });

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        yield* interrupt;

        const model = yield* waitFor(
          (m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null
        );

        expect(model.sessions.get(S)!.session.state).toBe("working");
        expect(model.sessions.get(S)!.turns[0]).toMatchObject({ status: "working", endedAt: null });

        const refused = yield* Effect.flip(send(S, "next"));
        expect(refused).toBeInstanceOf(CommandRejected);
        expect(
          yield* Effect.flip(
            dispatch(Command.cases.ArchiveSession.make({ sessionId: S, deleteMergedBranch: false }))
          )
        ).toBeInstanceOf(CommandRejected);

        // A Stop again asks the Harness again, and still nothing ends or closes.
        yield* interrupt;
        yield* waitUntil(() => harness.interrupts === 2);
        yield* Effect.sleep(Duration.times(GRACE, 3));
        expect(harness.closed).toBe(false);
        expect(driver.server.restarts).toBe(0);
        expect((yield* session).turns[0]).toMatchObject({ status: "working" });

        // The work was only slow to stop: the Harness ending the Turn frees the session.
        harness.emit(...confirms(harness));
        yield* waitFor((m) => m.sessions.get(S)?.session.state === "idle");
        yield* send(S, "next");
        yield* waitUntil(() => harness.turns.at(-1)?.prompt === "next");
      })
    );
  });

  test("a forced Stop restarts the server: the Turn ends, and the session beside it resumes", async () => {
    const driver = makeFakeDriver("codex", { sharedServer: () => true });

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        const harness = yield* working(driver);
        const beside = yield* working(driver, OTHER);

        // Force is for a Turn that didn't stop: not before a Stop, nor inside its grace.
        expect(yield* Effect.flip(force)).toBeInstanceOf(CommandRejected);
        yield* interrupt;
        expect(yield* Effect.flip(force)).toBeInstanceOf(CommandRejected);
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);
        expect(driver.server.restarts).toBe(0);

        yield* force;

        const model = yield* waitFor(
          (m) =>
            m.sessions.get(S)?.session.state === "dormant" &&
            m.sessions.get(OTHER)?.session.state === "needs-you"
        );

        expect(driver.server.restarts).toBe(1);
        expect(model.sessions.get(S)!.turns[0]).toMatchObject({ status: "interrupted" });
        // The Turn beside it went with the server: the user is told, and it is theirs to continue.
        expect(model.sessions.get(OTHER)!.turns[0]).toMatchObject({ status: "interrupted" });
        yield* waitUntil(() => harness.closed && beside.closed);

        yield* dispatch(Command.cases.Continue.make({ sessionId: OTHER }));
        yield* waitFor((m) => m.sessions.get(OTHER)?.session.state === "working");
        yield* send(S, "after the restart");
        yield* waitUntil(() => driver.latest(S)?.turns.at(-1)?.prompt === "after the restart");
        expect(driver.sessions).toHaveLength(4);
      })
    );
  });

  test.each(["missing", "unconfirmed"])(
    "forcing a pending child Stop with a %s restart owner keeps its Turn, roster and attachment",
    async (mode) => {
      const { fake, start } = setup({ endChildTurn: false });
      const { kind, capabilities, probe, open } = fake.driver;

      const driver = {
        ...fake,
        driver: {
          kind,
          capabilities,
          probe,
          open: (options: Parameters<typeof open>[0]) =>
            open(options).pipe(
              Effect.map((session) => ({
                ...session,
                restartServer:
                  mode === "missing"
                    ? undefined
                    : () => ({ owner: fake.server, stop: Effect.succeed(false) }),
              }))
            ),
        },
      };

      await run(
        layerFor(driver),
        Effect.gen(function* () {
          const harness = yield* start;
          const store = yield* EventStore;
          yield* dispatch(tighten);
          yield* waitFor((m) => m.sessions.get(child)?.turns[0]?.interruptUnconfirmedAt != null);
          const before = harness.interrupts;
          yield* dispatch(Command.cases.Interrupt.make({ sessionId: child, force: true }));
          // A subsequent interrupt in the same lane proves the force has finished.
          yield* dispatch(Command.cases.Interrupt.make({ sessionId: child })).pipe(Effect.ignore);
          yield* waitUntil(() => harness.closed || harness.interrupts > before);
          const record = (yield* store.model).sessions.get(child)!;
          expect(record.session.subagent?.stopPending).toBe(true);
          expect(record.turns[0]?.status).toBe("working");
          expect(record.session.backgroundTasks).toEqual([commandTask]);
          expect(record.subagents.has(worker)).toBe(true);
          expect(harness.closed).toBe(false);
        })
      );
    }
  );

  test("InterruptUnconfirmed is held from Clients that didn't announce it too", async () => {
    const driver = makeFakeDriver("codex", { sharedServer: () => true });

    await run(
      layerFor(driver),
      Effect.gen(function* () {
        yield* working(driver);
        yield* interrupt;
        yield* waitFor((m) => m.sessions.get(S)?.turns[0]?.interruptUnconfirmedAt != null);

        expect(yield* tagsFor(["session.interrupt-requested"])).toContain("InterruptUnconfirmed");
        expect(yield* tagsFor([])).not.toContain("InterruptUnconfirmed");
      })
    );
  });
});
