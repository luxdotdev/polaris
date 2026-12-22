import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  SessionId,
  WorktreeSetup,
  WorktreeSetupRun,
  WorkerPlacement,
  PreparedWorktree,
} from "@polaris/protocol";
import { Deferred, Effect, Layer, Fiber, Struct } from "effect";
import { HarnessRegistry } from "../../services.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { removeTempDir, tempDir } from "../../git/testing.ts";
import { session } from "../delivery/testing.ts";
import { CID, HOST, task, planned } from "../../engine/constellation.testing.ts";
import { prepareSession } from "../composition/prepare.ts";
import { setupEnv } from "./env.ts";
import { SetupExecutor, setupCommand, WorktreeSetupService } from "./index.ts";
import { executeSetup } from "./process.ts";
import { posixTest } from "../../platform/testing.ts";

const shellSetupTest = posixTest(
  "setup commands here are POSIX shell lines; Windows runs setup under cmd.exe (ENG-318)"
);

const SID = SessionId.make("setup-worker");

const fixture = (root: string, execute: typeof SetupExecutor.Service = executeSetup) =>
  WorktreeSetupService.layer.pipe(
    Layer.provide(Layer.succeed(SetupExecutor)(execute)),
    Layer.provideMerge(
      Layer.mergeAll(
        EventStore.layerSqlite(join(root, "state.sqlite")),
        Layer.succeed(HarnessRegistry)({
          get: () => Effect.succeed(makeFakeDriver("codex").driver),
          all: Effect.succeed([]),
        })
      )
    )
  );

const seed = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: CommandId.make("seed"),
    decide: () =>
      Effect.succeed([DomainEvent.cases.SessionCreated.make({ session: session(SID) })]),
  });
});

test("detects all supported lockfiles in priority order; custom/disabled/no lock are explicit", async () => {
  const root = tempDir();

  try {
    expect(await Effect.runPromise(setupCommand(root, null))).toBe("");

    for (const [lock, command] of [
      ["uv.lock", "uv sync"],
      ["pnpm-lock.yaml", "pnpm install"],
      ["package-lock.json", "npm ci"],
      ["bun.lock", "bun install"],
    ]) {
      await writeFile(join(root, lock!), "");
      expect(await Effect.runPromise(setupCommand(root, null))).toBe(command!);
    }

    expect(await Effect.runPromise(setupCommand(root, WorktreeSetup.cases.Disabled.make({})))).toBe(
      ""
    );
    expect(
      await Effect.runPromise(
        setupCommand(root, WorktreeSetup.cases.Command.make({ command: "make setup" }))
      )
    ).toBe("make setup");
  } finally {
    removeTempDir(root);
  }
});

test("worktree setup forwards download cache paths, not registry credentials", () => {
  const cache = { BUN_INSTALL_CACHE_DIR: "/cache/bun", electron_config_cache: "/cache/electron" };

  // Windows children also get the variable that keeps them off the worktree's own `bun`.
  const windows = process.platform === "win32" ? { NoDefaultCurrentDirectoryInExePath: "1" } : {};

  expect(setupEnv({ ...cache, NPM_TOKEN: "not-for-setup" })).toEqual({ ...cache, ...windows });
});

test("a bun repo's worktree:setup script runs after the install, never for other managers", async () => {
  const root = tempDir();

  try {
    await writeFile(join(root, "bun.lock"), "");
    await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    expect(await Effect.runPromise(setupCommand(root, null))).toBe("bun install");

    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ scripts: { "worktree:setup": "bun run build" } })
    );
    expect(await Effect.runPromise(setupCommand(root, null))).toBe(
      "bun install && bun run worktree:setup"
    );

    await writeFile(join(root, "package.json"), "{ not json");
    expect(await Effect.runPromise(setupCommand(root, null))).toBe("bun install");
  } finally {
    removeTempDir(root);
  }
});

const finished = (run: WorktreeSetupRun, exitCode: number, output: string) =>
  new WorktreeSetupRun(
    Struct.assign(run, {
      status: exitCode === 0 ? ("completed" as const) : ("failed" as const),
      exitCode,
      output,
      endedAt: run.startedAt,
    })
  );

const preparation = (root: string) => ({
  key: "dispatch:A",
  graph: planned([task()]).graph,
  task: task(),
  previous: null,
  placement: WorkerPlacement.cases.New.make({ hostId: HOST }),
  worktree: PreparedWorktree.make({
    worktree: root,
    repoPath: root,
    branch: "main",
    base: "HEAD",
    managed: true,
    managedBranch: true,
  }),
});

const command = (value: string) => WorktreeSetup.cases.Command.make({ command: value });

test("preparation awaits setup; failure records attention without an Attempt or Turn", async () => {
  const root = tempDir();

  const program = Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();

    const execute: typeof SetupExecutor.Service = (run) =>
      run.command === "prepare fixture"
        ? Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(finished(run, 0, "ready"))
          )
        : Effect.succeed(finished(run, 7, "broken"));

    const input = preparation(root);

    yield* Effect.gen(function* () {
      const pending = yield* prepareSession(
        { ...input, worktreeSetup: command("prepare fixture") },
        HOST
      ).pipe(Effect.forkChild);

      const store = yield* EventStore;

      const first = yield* Effect.raceFirst(
        Deferred.await(started).pipe(Effect.as("setup started")),
        Fiber.join(pending).pipe(Effect.as("Attempt returned before setup"))
      );

      expect(first).toBe("setup started");
      expect(pending.pollUnsafe()).toBeUndefined();
      expect(
        (yield* store.model).sessions.get(SessionId.make("dispatch:A:worker"))?.session
          .worktreeSetup?.status
      ).toBe("running");
      yield* Deferred.succeed(release, undefined);

      const attempt = yield* Fiber.join(pending);
      const worker = (yield* store.model).sessions.get(attempt.sessionId)!;
      expect(worker.session.worktreeSetup).toMatchObject({ output: "ready", status: "completed" });
      expect(worker.turns).toHaveLength(0);
      expect((yield* store.model).hostResources?.leases.size).toBe(0);

      const failed = yield* prepareSession(
        { ...input, key: "fail:A", worktreeSetup: command("fail fixture") },
        HOST
      ).pipe(Effect.flip);

      expect(failed.findings[0]?.code).toBe("E-SETUP");
      const failedWorker = (yield* store.model).sessions.get(SessionId.make("fail:A:worker"))!;
      expect(failedWorker.session.state).toBe("failed");
      expect(failedWorker.session.worktreeSetup).toMatchObject({ output: "broken", exitCode: 7 });
      expect(failedWorker.turns).toHaveLength(0);
      expect((yield* store.model).constellations.size).toBe(0);
    }).pipe(Effect.provide(fixture(root, execute)));
  });

  await Effect.runPromise(program);
}, 15_000);

test("successful command retries are durable; failed setup can be repaired with the same dispatch ID", async () => {
  const root = tempDir();
  let executions = 0;

  const execute: typeof SetupExecutor.Service = (run) =>
    Effect.sync(() => {
      executions++;

      if (executions === 1) return finished(run, 7, "broken");

      if (executions === 2) return finished(run, 0, "repaired");

      throw new Error("A completed setup ran again");
    });

  const invoke = Effect.gen(function* () {
    return yield* (yield* WorktreeSetupService).run(
      SID,
      "retry:A",
      root,
      command("repair fixture"),
      CID,
      task().id
    );
  });

  const repaired = await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      yield* seed;
      expect(yield* invoke).toMatchObject({ status: "failed", output: "broken" });
      const fixed = yield* invoke;
      expect(fixed).toMatchObject({ status: "completed", output: "repaired" });
      expect((yield* invoke)?.id).toBe(fixed?.id);
      expect((yield* store.model).sessions.get(SID)!.session.turnCount).toBe(0);

      return fixed;
    }).pipe(Effect.provide(fixture(root, execute)))
  );

  await Effect.runPromise(
    Effect.gen(function* () {
      expect((yield* invoke)?.id).toBe(repaired?.id);
      const store = yield* EventStore;
      expect((yield* store.model).sessions.get(SID)?.session.worktreeSetup?.status).toBe(
        "completed"
      );
    }).pipe(Effect.provide(fixture(root, execute)))
  );
}, 15_000);

shellSetupTest(
  "canceling setup terminates its subprocess and records failed attention",
  async () => {
    const root = tempDir();
    await Effect.runPromise(
      Effect.gen(function* () {
        const spawned = yield* Deferred.make<Bun.Subprocess<"ignore", "pipe", "pipe">>();

        const execute: typeof SetupExecutor.Service = (run) =>
          executeSetup(run, {
            onSpawn: (child) => Deferred.doneUnsafe(spawned, Effect.succeed(child)),
          });

        yield* Effect.gen(function* () {
          yield* seed;
          const setup = yield* WorktreeSetupService;
          const store = yield* EventStore;

          const pending = yield* setup
            .run(SID, "cancel:A", root, command("exec /bin/sleep 600"), CID, task().id)
            .pipe(Effect.forkChild);

          const child = yield* Deferred.await(spawned);

          try {
            expect(child.exitCode).toBeNull();
            expect(child.signalCode).toBeNull();
            yield* Fiber.interrupt(pending);
            expect(child.signalCode).toBe("SIGKILL");
            yield* Effect.promise(() => child.exited);

            const session = (yield* store.model).sessions.get(SID)!.session;
            expect(session.worktreeSetup?.status).toBe("failed");
            expect(session.state).toBe("failed");
          } finally {
            child.kill("SIGKILL");
            yield* Effect.promise(() => child.exited);
          }
        }).pipe(Effect.provide(fixture(root, execute)));
      })
    );
  },
  15_000
);

shellSetupTest(
  "setup children get no credentials, agent sockets or hand-off envelope from the Daemon",
  async () => {
    const root = tempDir();

    const injected = {
      SSH_AUTH_SOCK: "/tmp/agent.sock",
      ANTHROPIC_API_KEY: "sk-ant-fixture",
      GITHUB_TOKEN: "ghp_fixture",
      POLARIS_HANDOFF: "envelope",
    };

    const saved = Object.fromEntries(Object.keys(injected).map((key) => [key, process.env[key]]));
    Object.assign(process.env, injected);

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* seed;

            const run = yield* (yield* WorktreeSetupService).run(
              SID,
              "env:A",
              root,
              WorktreeSetup.cases.Command.make({ command: "env" }),
              CID,
              task().id
            );

            const names = (run?.output ?? "").split("\n").map((line) => line.split("=")[0]);
            expect(names).toContain("PATH");
            expect(names).toContain("HOME");
            expect(names.filter((name) => name! in injected)).toEqual([]);
          })
        ).pipe(Effect.provide(fixture(root)))
      );
    } finally {
      for (const [key, value] of Object.entries(saved))
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      removeTempDir(root);
    }
  }
);

// Trust gates language tooling only (ADR 0124): no Trust record exists for this Workspace.
test.each([
  ["a lockfile-detected install", null, "bun install"],
  ["a custom command", command("prepare fixture"), "prepare fixture"],
] as const)(
  "dispatch to an untrusted workspace runs %s",
  async (_name, setting, expected) => {
    const repo = tempDir();
    const state = tempDir("polaris-state-");
    await writeFile(join(repo, "bun.lock"), "");

    const execute: typeof SetupExecutor.Service = (run) =>
      Effect.sync(() => {
        expect(run.command).toBe(expected);
        expect(run.cwd).toBe(repo);

        return finished(run, 0, "installed fixture");
      });

    await Effect.runPromise(
      Effect.gen(function* () {
        const attempt = yield* prepareSession(
          { ...preparation(repo), worktreeSetup: setting },
          HOST
        );

        const worker = (yield* (yield* EventStore).model).sessions.get(attempt.sessionId);
        expect(worker?.session.worktreeSetup).toMatchObject({
          status: "completed",
          command: expected,
          output: "installed fixture",
        });
      }).pipe(Effect.provide(fixture(state, execute)))
    );
  },
  15_000
);
