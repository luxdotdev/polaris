/** `StopSubagent`: refused where the Harness can't or the Subagent isn't working; else the live Harness stops it. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { Command, SessionId, SessionPlacement, SubagentId } from "@polaris/protocol";
import { Effect, Exit } from "effect";
import { makeRepo } from "../git/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { Engine } from "./Engine.ts";
import { cid, engineLayer, makeFakeDriver, makeFakes, tempDir, waitFor } from "./testing.ts";

const sessionId = SessionId.make("s-stop-sub");

const SUB = SubagentId.make("sub-1");

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const stop = (subagentId: SubagentId) =>
  Effect.exit(dispatch(Command.cases.StopSubagent.make({ sessionId, subagentId })));

const run = (stopSubagent: boolean) => {
  const claude = makeFakeDriver("claude", { stopSubagent });

  return Effect.runPromise(
    Effect.gen(function* () {
      const repo = yield* Effect.promise(() => makeRepo());
      yield* dispatch(Command.cases.RegisterWorkspace.make({ path: repo, name: null }));
      const model = yield* waitFor((m) => [...m.workspaces.values()].some((w) => w.path === repo));
      const workspace = [...model.workspaces.values()].find((w) => w.path === repo)!;

      yield* dispatch(
        Command.cases.StartSession.make({
          sessionId,
          workspaceId: workspace.id,
          harness: "claude",
          placement: SessionPlacement.cases.InPlace.make({}),
          permissionMode: "supervised",
          model: null,
          effort: null,
          prompt: "explore",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "working");
      const harness = claude.latest(sessionId)!;
      const unknown = yield* stop(SUB);

      harness.emit(
        HarnessEvent.SubagentStarted({
          turnId: harness.turns[0]!.turnId,
          subagentId: SUB,
          parentItemId: "call-1",
          title: "Find the bug",
          agent: "Explore",
          model: null,
        })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.subagents.has(SUB) === true);
      const working = yield* stop(SUB);

      if (stopSubagent) while (harness.stoppedSubagents.length < 1) yield* Effect.sleep("2 millis");
      harness.emit(HarnessEvent.SubagentEnded({ subagentId: SUB, status: "interrupted" }));
      yield* waitFor((m) => m.sessions.get(sessionId)?.subagents.get(SUB)?.status !== "working");
      const ended = yield* stop(SUB);

      return { unknown, working, ended, stopped: harness.stoppedSubagents };
    }).pipe(
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [claude],
        })
      )
    )
  );
};

test("a working Subagent is stopped through its Harness; one not working is refused", async () => {
  const result = await run(true);

  expect(JSON.stringify(result.unknown)).toContain("subagent sub-1 is not working");
  expect(Exit.isSuccess(result.working)).toBe(true);
  expect(result.stopped).toEqual(["sub-1"]);
  expect(JSON.stringify(result.ended)).toContain("subagent sub-1 is not working");
}, 30_000);

test("a Harness that can't stop one Subagent refuses, saying so", async () => {
  const result = await run(false);

  expect(JSON.stringify(result.working)).toContain("claude cannot stop one subagent");
  expect(result.stopped).toEqual([]);
}, 30_000);
