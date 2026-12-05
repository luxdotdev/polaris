/**
 * Stop against the real drivers (README.md, "Stop"): each one's fake Harness takes the
 * interrupt and never ends the Turn, so the Engine closes it once the grace runs out.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Command, type HarnessKind, SessionId, SessionPlacement } from "@polaris/protocol";
import { Duration, Effect, type Scope } from "effect";
import { makeClaudeDriver } from "../harness/claude/ClaudeDriver.ts";
import { FakeClaude } from "../harness/claude/fakeClaude.ts";
import { makeCodexDriver } from "../harness/codex/CodexDriver.ts";
import { startFakeAppServer } from "../harness/codex/testing/FakeAppServer.ts";
import { scripted, THREAD, turn } from "../harness/codex/testing/session.ts";
import type { HarnessDriver } from "../harness/HarnessDriver.ts";
import { makeOpenCodeDriver } from "../harness/opencode/OpenCodeDriver.ts";
import { events as openCodeEvents } from "../harness/opencode/testing/events.ts";
import { FAKE_SESSION_ID, makeFakeServer } from "../harness/opencode/testing/FakeServer.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { Engine } from "./Engine.ts";
import { cid, engineLayer, fakeRepo, makeFakes, tempDir, waitFor, waitUntil } from "./testing.ts";

const S = SessionId.make("s-stop");

const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

/** A driver on its fake Harness, and what the fake saw of the Stop. */
interface Case {
  readonly driver: Effect.Effect<HarnessDriver, never, Scope.Scope>;
  /** Called once the Turn is with the Harness, for fakes that must say it started. */
  readonly begin: () => void;
  /** The Harness was asked to interrupt. */
  readonly asked: () => boolean;
  /** Polaris let go of the Harness's session. */
  readonly closed: () => boolean;
}

const claude = (): Case => {
  const fake = new FakeClaude();

  return {
    driver: Effect.succeed(
      makeClaudeDriver({
        query: fake.query,
        claudePath: () => "/opt/bin/claude",
        stagingDir: "/tmp/polaris-staging",
      })
    ),
    begin: () => {},
    asked: () => fake.interrupts === 1,
    closed: () => fake.closed,
  };
};

const codex = (): Case => {
  // Socket paths must stay under ~104 bytes.
  const dir = newTempDir("pcx-", { short: true });
  const path = join(dir, "s.sock");

  const server = startFakeAppServer(
    path,
    scripted((request, conn) => {
      if (request.method !== "turn/start") return;
      conn.reply({ turn: turn("t1") });
      conn.notify("turn/started", { threadId: THREAD, turn: turn("t1") });
      // `turn/interrupt` falls through: app-server never answers it, nor ends the Turn.
    })
  );

  cleanup.push(server.stop, () => removeTempDir(dir));

  return {
    driver: makeCodexDriver({
      socketPath: path,
      spawnAppServer: false,
      codexPath: "/opt/codex/bin/codex",
    }),
    begin: () => {},
    asked: () => server.requests("turn/interrupt").length === 1,
    closed: () => server.requests("thread/unsubscribe").length === 1,
  };
};

const opencode = (): Case => {
  const fake = makeFakeServer();
  cleanup.push(fake.stop);

  return {
    driver: makeOpenCodeDriver({
      opencodePath: () => "/usr/local/bin/opencode",
      server: fake.asServer(),
      modelsDirectory: tempDir(),
    }),
    // OpenCode has no Turn id: the Turn is the run the server says it started.
    begin: () => fake.emit(openCodeEvents(FAKE_SESSION_ID).started()),
    asked: () => fake.sent(`POST /api/session/${FAKE_SESSION_ID}/interrupt`).length === 1,
    closed: () => fake.openStreams() === 0,
  };
};

const CASES: ReadonlyArray<readonly [HarnessKind, () => Case]> = [
  ["claude", claude],
  ["codex", codex],
  ["opencode", opencode],
];

const dispatch = (command: Command) =>
  Effect.flatMap(Engine, (engine) =>
    engine.dispatch({ commandId: cid(), command, deviceLabel: "MacBook" })
  );

describe("Stop, with a Harness that never ends the Turn", () => {
  test.each(CASES)(
    "%s is closed after the grace and its Turn ends Interrupted",
    async (kind, make) => {
      const fake = make();

      const program = Effect.gen(function* () {
        const driver = yield* fake.driver;

        yield* Effect.gen(function* () {
          yield* dispatch(Command.cases.RegisterWorkspace.make({ path: fakeRepo(), name: null }));
          const model = yield* waitFor((m) => m.workspaces.size === 1);

          yield* dispatch(
            Command.cases.StartSession.make({
              sessionId: S,
              workspaceId: [...model.workspaces.keys()][0]!,
              harness: kind,
              placement: SessionPlacement.cases.InPlace.make({}),
              permissionMode: "supervised",
              model: null,
              effort: null,
              prompt: "run the whole suite",
              attachments: [],
            })
          );
          yield* waitFor((m) => m.sessions.get(S)?.session.state === "working", 5000);
          fake.begin();
          // The Harness has the Turn before it is stopped.
          yield* Effect.sleep(Duration.millis(20));

          yield* dispatch(Command.cases.Interrupt.make({ sessionId: S }));
          yield* waitUntil(fake.asked, 2000, "the Harness is asked to interrupt");
          expect(fake.closed()).toBe(false);

          const stopped = yield* waitFor(
            (m) => m.sessions.get(S)?.session.state === "dormant",
            3000
          );

          const last = stopped.sessions.get(S)!.turns[0]!;
          expect(last.status).toBe("interrupted");
          expect(last.interruptRequestedAt).not.toBeNull();
          expect(last.endedAt).not.toBeNull();
          yield* waitUntil(fake.closed, 3000, "the Harness's session is closed");
        }).pipe(
          Effect.provide(
            engineLayer({
              filename: join(tempDir(), "state.sqlite"),
              fakes: makeFakes(),
              drivers: [{ driver, sessions: [], latest: () => undefined, follow: NO_FOLLOW }],
              interruptGrace: Duration.millis(120),
            })
          )
        );
      });

      await Effect.runPromise(Effect.scoped(program));
    }
  );
});

const NO_FOLLOW = { emit: () => {}, released: [] };
