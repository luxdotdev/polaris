import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, CommandRejected, DomainEvent } from "@polaris/protocol";
import { Effect } from "effect";
import { makeClaudeDriver } from "../harness/claude/ClaudeDriver.ts";
import { FakeClaude, holdClaudeProcess } from "../harness/claude/fakeClaude.ts";
import { EventStore } from "../store/EventStore.ts";
import { patchSession } from "../store/patch.ts";
import { working } from "./Engine.interrupt.testing.ts";
import { archive, child, dispatch, end, parent } from "./subagentBackground.testing.ts";
import { engineLayer, makeFakeDriver, makeFakes, tempDir, waitFor, waitUntil } from "./testing.ts";

for (const loss of ["unexpected SDK EOF", "a timed-out query close"] as const) {
  test(`Archive after ${loss} waits for the Claude Subagent's actual child`, async () => {
    let finishReports = false;

    const lead = makeFakeDriver("codex", {
      onTurn: (input) => (finishReports ? [end(input.turnId)] : []),
    });

    const sdk = new FakeClaude();
    let release: (() => Promise<void>) | undefined;

    const driver = makeClaudeDriver({
      claudePath: () => process.execPath,
      query: (params) => {
        release = holdClaudeProcess(params.options!);

        return sdk.query(params);
      },
    });

    const layer = engineLayer({
      filename: join(tempDir(), "state.sqlite"),
      fakes: makeFakes(),
      drivers: [lead, { ...makeFakeDriver("claude"), driver }],
      interruptGrace: "100 millis",
    });

    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* EventStore;
          yield* working(lead, parent);
          yield* waitUntil(
            () => lead.latest(parent)?.turns.length === 1,
            undefined,
            "Lead Turn delivered"
          );
          const leadHarness = lead.latest(parent)!;
          const record = (yield* store.model).sessions.get(parent)!;
          const parentTurnId = record.turns[0]!.id;
          finishReports = true;
          leadHarness.emit(end(parentTurnId));
          yield* waitFor((m) => m.sessions.get(parent)?.session.state === "idle");

          const subagent = patchSession(record.session, {
            id: child,
            harness: "claude",
            state: "dormant",
            turnCount: 0,
            currentUserTurn: null,
            harnessCursor: null,
            subagent: { parentSessionId: parent, parentTurnId, name: "fixtures", background: true },
          });

          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: subagent })]),
          });
          yield* dispatch(
            Command.cases.SendTurn.make({ sessionId: child, prompt: "Wait", attachments: [] })
          );
          yield* Effect.promise(() => sdk.nextInput(0));

          if (loss === "unexpected SDK EOF") {
            sdk.exit();
            yield* waitFor(
              (m) =>
                m.sessions.get(child)?.session.state === "failed" &&
                m.sessions.get(parent)?.turns.length === 2 &&
                m.sessions.get(parent)?.session.state === "idle"
            );
          }

          const rejection = yield* dispatch(archive).pipe(Effect.flip);

          if (!(rejection instanceof CommandRejected)) throw rejection;
          expect(rejection.reason).toContain("not confirm");

          if (loss === "a timed-out query close") {
            yield* waitFor(
              (m) => m.sessions.get(child)?.turns[0]?.interruptUnconfirmedAt != null,
              undefined,
              "Claude query close leaves the Turn unconfirmed"
            );
            expect(sdk.closed).toBe(true);
            const retry = yield* dispatch(archive).pipe(Effect.flip);

            if (!(retry instanceof CommandRejected)) throw retry;
            expect(retry.reason).toContain("not confirm");
          }

          const pending = yield* store.model;
          expect(pending.sessions.get(child)?.session.subagent?.stopPending).toBe(true);
          expect(pending.sessions.get(parent)?.session.state).not.toBe("archived");
          yield* Effect.promise(release!);
          yield* waitFor(
            (m) =>
              !m.sessions.get(child)?.session.subagent?.stopPending &&
              m.sessions.get(parent)?.turns.length === 2 &&
              m.sessions.get(parent)?.session.state === "idle",
            undefined,
            "actual Claude process exit clears the child fence and the Lead settles"
          );
          yield* dispatch(archive);
          expect((yield* store.model).sessions.get(parent)?.session.state).toBe("archived");
        }).pipe(Effect.provide(layer))
      );
    } finally {
      await release?.();
    }
  }, 30_000);
}
