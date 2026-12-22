import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CommandId,
  DomainEvent,
  SessionId,
  WorktreeSetup,
  WorkerPlacement,
  PreparedWorktree,
} from "@polaris/protocol";
import { Effect, Layer, Fiber } from "effect";
import { HarnessRegistry } from "../../services.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { makeRepo, removeTempDir, tempDir } from "../../git/testing.ts";
import { session } from "../delivery/testing.ts";
import { CID, HOST, task, planned } from "../../engine/constellation.testing.ts";
import { prepareSession } from "../composition/prepare.ts";
import { setupCommand, WorktreeSetupService } from "./index.ts";
import { setupEnv } from "./env.ts";
import { posixTest } from "../../platform/testing.ts";

const shellSetupTest = posixTest(
  "setup commands here are POSIX shell lines; Windows runs setup under cmd.exe (ENG-318)"
);

const SID = SessionId.make("setup-worker");

const fixture = (root: string) =>
  WorktreeSetupService.layer.pipe(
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

  expect(setupEnv({ ...cache, NPM_TOKEN: "not-for-setup" })).toEqual(cache);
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

shellSetupTest(
  "preparation completes setup before Attempt time; failure records attention without an Attempt or Turn",
  async () => {
    const root = await makeRepo();

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const graph = planned([task()]).graph;

            const input = {
              key: "dispatch:A",
              graph,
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
              worktreeSetup: WorktreeSetup.cases.Command.make({
                command: "printf ready; mkdir node_modules",
              }),
            };

            const attempt = yield* prepareSession(input, HOST);
            const store = yield* EventStore;
            const worker = (yield* store.model).sessions.get(attempt.sessionId)!;
            expect(worker.session.worktreeSetup?.output).toBe("ready");
            expect(worker.session.worktreeSetup?.status).toBe("completed");
            expect(Date.parse(attempt.startedAt)).toBeGreaterThanOrEqual(
              Date.parse(worker.session.worktreeSetup!.endedAt!)
            );
            expect(worker.turns).toHaveLength(0);
            expect((yield* store.model).hostResources?.leases.size).toBe(0);

            const failed = yield* prepareSession(
              {
                ...input,
                key: "fail:A",
                worktreeSetup: WorktreeSetup.cases.Command.make({
                  command: "printf broken >&2; exit 7",
                }),
              },
              HOST
            ).pipe(Effect.flip);

            expect(failed.findings[0]?.code).toBe("E-SETUP");

            const failedWorker = (yield* store.model).sessions.get(
              SessionId.make("fail:A:worker")
            )!;

            expect(failedWorker.session.state).toBe("failed");
            expect(failedWorker.session.worktreeSetup?.output).toBe("broken");
            expect(failedWorker.session.worktreeSetup?.exitCode).toBe(7);
            expect(failedWorker.turns).toHaveLength(0);
            expect((yield* store.model).constellations.size).toBe(0);
          })
        ).pipe(Effect.provide(fixture(root)))
      );
    } finally {
      removeTempDir(root);
    }
  }
);

shellSetupTest(
  "successful command retries are durable; failed setup can be repaired with the same dispatch ID",
  async () => {
    const root = tempDir();

    const command = "echo run >> setup-count; test -f ready";

    const program = Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        const setup = yield* WorktreeSetupService;

        const invoke = () =>
          setup.run(
            SID,
            "retry:A",
            root,
            WorktreeSetup.cases.Command.make({ command }),
            CID,
            task().id
          );

        yield* seed;
        expect((yield* invoke())?.status).toBe("failed");
        yield* Effect.promise(() => writeFile(join(root, "ready"), ""));
        expect((yield* invoke())?.status).toBe("completed");
        yield* invoke();
        expect((yield* store.model).sessions.get(SID)!.session.turnCount).toBe(0);
      })
    );

    try {
      await Effect.runPromise(program.pipe(Effect.provide(fixture(root))));
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* (yield* WorktreeSetupService).run(
              SID,
              "retry:A",
              root,
              WorktreeSetup.cases.Command.make({ command }),
              CID,
              task().id
            );
            expect(
              (yield* (yield* EventStore).model).sessions.get(SID)!.session.worktreeSetup?.status
            ).toBe("completed");
          })
        ).pipe(Effect.provide(fixture(root)))
      );
      expect(await readFile(join(root, "setup-count"), "utf8")).toBe("run\nrun\n");
    } finally {
      removeTempDir(root);
    }
  }
);

shellSetupTest(
  "canceling setup terminates its subprocess and records failed attention",
  async () => {
    const root = tempDir();

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* seed;
            const setup = yield* WorktreeSetupService;
            const store = yield* EventStore;

            const process = yield* setup
              .run(
                SID,
                "cancel:A",
                root,
                WorktreeSetup.cases.Command.make({ command: "echo $$ > pid; exec sleep 60" }),
                CID,
                task().id
              )
              .pipe(Effect.forkChild);

            yield* Effect.promise(async () => {
              while (true) {
                try {
                  await readFile(join(root, "pid"));

                  return;
                } catch {
                  await Bun.sleep(5);
                }
              }
            });
            yield* Fiber.interrupt(process);

            const card = (yield* store.model).sessions.get(SID)!.session.worktreeSetup;
            expect(card?.status).toBe("failed");
            expect((yield* store.model).sessions.get(SID)!.session.state).toBe("failed");

            const pid = Number(yield* Effect.promise(() => readFile(join(root, "pid"), "utf8")));
            expect(() => globalThis.process.kill(pid, 0)).toThrow();
          })
        ).pipe(Effect.provide(fixture(root)))
      );
    } finally {
      removeTempDir(root);
    }
  },
  10_000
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
  ["a lockfile-detected install", null],
  ["a custom command", WorktreeSetup.cases.Command.make({ command: "echo ran > ran" })],
] as const)(
  "dispatch to an untrusted workspace runs %s",
  async (_name, setting) => {
    const repo = await makeRepo();
    const state = tempDir("polaris-state-");
    await writeFile(join(repo, "package.json"), '{"scripts":{"preinstall":"echo ran > ran"}}');
    await writeFile(join(repo, "bun.lock"), "");

    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const attempt = yield* prepareSession(
              {
                key: "untrusted:A",
                graph: planned([task()]).graph,
                task: task(),
                previous: null,
                placement: WorkerPlacement.cases.New.make({ hostId: HOST }),
                worktree: PreparedWorktree.make({
                  worktree: repo,
                  repoPath: repo,
                  branch: "main",
                  base: "HEAD",
                  managed: true,
                  managedBranch: true,
                }),
                worktreeSetup: setting,
              },
              HOST
            );

            const worker = (yield* (yield* EventStore).model).sessions.get(attempt.sessionId);
            expect(worker?.session.worktreeSetup?.status).toBe("completed");
            expect(yield* Effect.promise(() => readFile(join(repo, "ran"), "utf8"))).toContain(
              "ran"
            );
          })
        ).pipe(Effect.provide(fixture(state)))
      );
    } finally {
      removeTempDir(repo);
      removeTempDir(state);
    }
  },
  20_000
);
