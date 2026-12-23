import { expect, test } from "bun:test";
import { Command, CommandRejected } from "@polaris/protocol";
import { Effect, Latch } from "effect";
import { HarnessError, HarnessEvent } from "../harness/HarnessDriver.ts";
import { patchSession } from "../store/patch.ts";
import { decideSession } from "./session.ts";
import { AT, initialSnapshot, stepModel } from "./session.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import {
  child,
  commandTask,
  dispatch,
  end,
  parent,
  setup,
  worker,
} from "./subagentBackground.testing.ts";
import { GRACE, layerOn, run } from "./Engine.interrupt.testing.ts";
import { makeFakes, waitFor, waitUntil } from "./testing.ts";

const scenarios = [
  "ambiguous",
  "rejected",
  "rejected after reconnect",
  "replaced owner",
  "successor Turn",
] as const;

for (const scenario of scenarios) {
  test(`child prompt failure: ${scenario}`, async () => {
    const rejected = scenario === "rejected" || scenario === "rejected after reconnect";
    const { fake, start } = setup({ endChildTurn: rejected });
    const release = Latch.makeUnsafe(false);
    let owner = fake.server;

    const driver = {
      ...fake,
      driver: {
        ...fake.driver,
        open: (options: Parameters<typeof fake.driver.open>[0]) =>
          fake.driver.open(options).pipe(
            Effect.map((session) => ({
              ...session,
              restartServer: () => ({ owner, stop: Effect.succeed(false) }),
              sendTurn: (input: Parameters<typeof session.sendTurn>[0]) => {
                if (options.sessionId !== child || input.prompt === "successor")
                  return session.sendTurn(input);

                if (rejected && input.prompt !== "reject") return session.sendTurn(input);

                if (rejected)
                  return Effect.suspend(() => {
                    // The send replaced its own connection (an argv reconnect) before the refusal.
                    if (scenario === "rejected after reconnect") owner = { restarts: 0 };

                    return new HarnessError({
                      harness: "codex",
                      message: "Input rejected",
                      notSubmitted: true,
                    });
                  });

                return session
                  .sendTurn(input)
                  .pipe(
                    Effect.andThen(release.await),
                    Effect.andThen(
                      new HarnessError({ harness: "codex", message: "Missing turn/start response" })
                    )
                  );
              },
            }))
          ),
      },
    };

    await run(
      layerOn(makeFakes(), driver, GRACE),
      Effect.gen(function* () {
        const harness = yield* start;
        const store = yield* EventStore;
        const first = harness.turns[0]!.turnId;

        if (scenario === "replaced owner") owner = { restarts: 0 };

        if (scenario === "successor Turn") {
          harness.emit(end(first));
          yield* waitFor((m) => m.sessions.get(child)?.turns[0]?.status === "completed");
          yield* dispatch(
            Command.cases.SendTurn.make({ sessionId: child, prompt: "successor", attachments: [] })
          );
        }

        if (rejected)
          yield* dispatch(
            Command.cases.SendTurn.make({ sessionId: child, prompt: "reject", attachments: [] })
          );
        yield* release.open;
        // This child-lane command runs after the failed delivery has settled.

        yield* dispatch(Command.cases.StopSubagent.make({ sessionId: child, subagentId: worker }));
        yield* waitUntil(
          () => fake.sessions.some((h) => h.stoppedSubagents.includes(worker)),
          undefined,
          "native Stop passed the child delivery lane"
        );
        const record = (yield* store.model).sessions.get(child)!;
        expect(record.session.backgroundTasks).toEqual([commandTask]);
        expect(record.subagents.has(worker)).toBe(true);
        expect(record.session.subagent?.stopPending === true).toBe(scenario === "ambiguous");
        expect(record.turns.at(-1)?.status).toBe(rejected ? "failed" : "working");

        if (scenario === "successor Turn") {
          yield* waitUntil(() => fake.latest(child)?.turns.at(-1)?.prompt === "successor");
          expect(record.turns.at(-1)?.prompt).toBe("successor");
        }

        if (rejected) {
          fake
            .latest(child)!
            .emit(
              HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
              HarnessEvent.SubagentEnded({ subagentId: worker, status: "completed" })
            );
          yield* waitFor(
            (m) =>
              m.sessions.get(child)?.session.backgroundTasks.length === 0 &&
              m.sessions.get(child)?.subagents.size === 0
          );
          yield* dispatch(
            Command.cases.SendTurn.make({ sessionId: child, prompt: "successor", attachments: [] })
          );
          yield* waitUntil(() => fake.latest(child)?.turns.at(-1)?.prompt === "successor");
        }

        if (scenario === "ambiguous") {
          expect(record.turns.at(-1)?.id).toBe(first);

          const archive = Command.cases.ArchiveSession.make({
            sessionId: child,
            deleteMergedBranch: false,
          });

          expect(yield* Effect.flip(dispatch(archive))).toBeInstanceOf(CommandRejected);
          harness.emit(
            end(first),
            HarnessEvent.BackgroundTasksChanged({ tasks: [] }),
            HarnessEvent.SubagentEnded({ subagentId: worker, status: "completed" })
          );
          yield* waitFor((m) => m.sessions.get(child)?.session.subagent?.stopPending === false);
        }
      }).pipe(Effect.ensuring(release.open))
    );
  });
}

test("a definitive rejection settles a concurrent child Stop when only the unsent Turn was fenced", () => {
  const started = stepModel(
    initialSnapshot(),
    { type: "start" },
    { harness: "codex", liveCoAttach: true, switchModel: true }
  ).next.machine.context.record!;

  const turnId = started.turns[0]!.id;

  const session = patchSession(started.session, {
    subagent: { parentSessionId: parent, parentTurnId: turnId, name: "child", background: true },
  });

  const stopped = decideSession({ ...started, session }, { type: "child.stopRequested", at: AT })
    .next.context.record!;

  expect(stopped.session.subagent?.stopPending).toBe(true);

  const failed = decideSession(stopped, {
    type: "session.fail",
    at: AT,
    message: "Rejected before submission",
    delivery: { turnId, currentOwner: true, uncertain: false },
  }).next.context.record!;

  expect(failed.session.subagent?.stopPending).toBe(false);
});
