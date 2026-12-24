/** A Harness that crashes while Idle, on the real Engine and as the spec's `HCrashed` (ENG-1172). */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Command, SessionId, SessionPlacement } from "@polaris/protocol";
import { Effect } from "effect";
import { toQuint, toUnits } from "../../../../packages/spec/scripts/replay.ts";
import { Engine } from "../engine/Engine.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  fakeRepo,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitForModel,
} from "../engine/testing.ts";
import { HarnessEvent } from "../harness/HarnessDriver.ts";
import { EventStore } from "../store/EventStore.ts";
import { abstractEvent } from "./engine.reference.testing.ts";

const S = SessionId.make("s1");

/** A Turn completes, the idle Harness dies, and the next message runs on a new one. */
const crashedTrace = (driver: ReturnType<typeof makeFakeDriver>) =>
  Effect.gen(function* () {
    const engine = yield* Engine;
    const store = yield* EventStore;
    const commands: Record<string, { device: string; command: Command }> = {};

    const send = (command: Command, label: string) => {
      const commandId = cid(label);
      commands[commandId] = { device: "mac", command };

      return engine.dispatch({ commandId, command, deviceLabel: "mac" });
    };

    const idleAfter = (turns: number) =>
      waitForModel((m) => {
        const record = m.sessions.get(S);

        return record?.session.state === "idle" && record.turns.length === turns;
      });

    yield* send(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }), "repo");
    const workspaceId = [...(yield* store.model).workspaces.keys()][0]!;

    yield* send(
      Command.cases.StartSession.make({
        sessionId: S,
        workspaceId,
        harness: "claude",
        placement: SessionPlacement.cases.InPlace.make({}),
        permissionMode: "supervised",
        model: null,
        effort: null,
        prompt: "Start work",
        attachments: [],
      }),
      "setup-s1"
    );
    yield* idleAfter(1);

    driver.latest(S)!.emit(HarnessEvent.Exited({ error: "segfault" }));
    const crashed = yield* waitForModel((m) => m.sessions.get(S)?.session.state !== "idle");

    yield* send(
      Command.cases.SendTurn.make({ sessionId: S, prompt: "Go on", attachments: [] }),
      "again"
    );
    yield* idleAfter(2);

    const upTo = (yield* store.model).sequence;
    const log = yield* store.readEvents({ sessionId: S, after: 0, upTo });

    return {
      crashed: crashed.sessions.get(S)!,
      opened: driver.sessions.length,
      trace: { log: log.map(abstractEvent), commands, restarts: [] },
    };
  });

test("an idle crash leaves the session Dormant, resumable, and replays in the spec (ENG-1172)", async () => {
  const driver = makeFakeDriver("claude", { onTurn: completesTurns() });

  const { crashed, opened, trace } = await Effect.runPromise(
    Effect.scoped(crashedTrace(driver)).pipe(
      Effect.provide(
        engineLayer({
          filename: join(tempDir(), "state.sqlite"),
          fakes: makeFakes(),
          drivers: [driver],
        })
      )
    )
  );

  expect(crashed.session.state).toBe("dormant");
  expect(crashed.session.lastError).toBeNull();
  expect(crashed.turns.map((turn) => turn.status)).toEqual(["completed"]);
  expect(opened).toBe(2);

  const crash = toUnits(trace).units.filter((unit) => unit.label === "s1 HCrashed");
  expect(crash.map((unit) => unit.events.map((event) => event.kind))).toEqual([
    ["ItemCompleted(1)", 'StateChanged("dormant")'],
  ]);

  const spec = resolve(import.meta.dir, "../../../../packages/spec");
  const dir = mkdtempSync(join(spec, ".idle-crash-"));

  try {
    const path = join(dir, "idle_crash_replay.qnt");
    writeFileSync(path, toQuint("idle_crash_replay", trace));

    const quint = Bun.spawn(
      [
        process.execPath,
        "run",
        "quint",
        "test",
        path,
        "--match=replayTest",
        "--backend=typescript",
      ],
      { cwd: spec, stdout: "pipe", stderr: "pipe", timeout: 90_000 }
    );

    const [exit, stdout, stderr] = await Promise.all([
      quint.exited,
      new Response(quint.stdout).text(),
      new Response(quint.stderr).text(),
    ]);

    expect(exit, stdout + stderr).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
