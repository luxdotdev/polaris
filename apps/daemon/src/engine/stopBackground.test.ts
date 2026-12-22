/** `StopBackgroundTasks`: refused unless the session lists the tasks; then the live Harness stops them. */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { BackgroundTask, Command, SessionId, SessionPlacement } from "@polaris/protocol";
import { Effect, Exit, Queue } from "effect";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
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

const sessionId = SessionId.make("s-stop");

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

const stop = (taskIds: ReadonlyArray<string> | null) =>
  dispatch(Command.cases.StopBackgroundTasks.make({ sessionId, taskIds }));

const devServer = new BackgroundTask({ id: "cmd1", kind: "command", description: "bun dev" });

const watcher = new BackgroundTask({ id: "cmd2", kind: "command", description: "bun watch" });

test("background work that outlived its Turn can be stopped, by id or all at once", async () => {
  const claude = makeFakeDriver("claude", { onTurn: completesTurns() });
  const stops = Effect.runSync(Queue.unbounded<ReadonlyArray<string>>());

  const driver = {
    ...claude,
    driver: {
      ...claude.driver,
      open: (options: Parameters<typeof claude.driver.open>[0]) =>
        claude.driver.open(options).pipe(
          Effect.map((session) => ({
            ...session,
            stopBackground: (ids: ReadonlyArray<string>) =>
              (session.stopBackground?.(ids) ?? Effect.void).pipe(
                Effect.tap(() => Queue.offer(stops, ids))
              ),
          }))
        ),
    },
  };

  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const repo = fakeRepo();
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
          prompt: "start the dev server",
          attachments: [],
        })
      );
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.state === "idle");
      const nothing = yield* Effect.exit(stop(null));

      claude
        .latest(sessionId)!
        .emit(HarnessEvent.BackgroundTasksChanged({ tasks: [devServer, watcher] }));
      yield* waitFor((m) => m.sessions.get(sessionId)?.session.backgroundTasks.length === 2);
      const unknown = yield* Effect.exit(stop(["cmd9"]));
      yield* stop(["cmd1"]);
      const byId = yield* Queue.take(stops);
      yield* stop(null);
      const all = yield* Queue.take(stops);

      return { nothing, unknown, byId, all };
    }).pipe(
      Effect.timeout("20 seconds"),
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [driver],
        })
      )
    )
  );

  expect(Exit.isFailure(result.nothing)).toBe(true);
  expect(JSON.stringify(result.nothing)).toContain("there is no background work to stop");
  expect(JSON.stringify(result.unknown)).toContain("there is no background task cmd9");
  expect(result.byId).toEqual(["cmd1"]);
  expect(result.all).toEqual(["cmd1", "cmd2"]);
}, 30_000);
