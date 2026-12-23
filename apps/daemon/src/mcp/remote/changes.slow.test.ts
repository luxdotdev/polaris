/**
 * `session`'s changes on a real repository with real Checkpoints: a fake Harness edits files,
 * and a Remote Agent reads per-file counts and the diff, within the budget, with a cut notice
 * and a `file` call that reads what was cut.
 */
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  Command,
  PersonId,
  RemoteAgentIdentity,
  REMOTE_TOOL_TEXT_MAX,
  type RemoteToolResult,
  TurnItem,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { Effect, type Schema } from "effect";
import { CheckpointsLive } from "../../git/Checkpoints.ts";
import { makeRepo } from "../../git/testing.ts";
import { Engine } from "../../engine/Engine.ts";
import { HarnessEvent, type TurnInput } from "../../harness/HarnessDriver.ts";
import {
  cid,
  completesTurns,
  engineLayer,
  makeFakeDriver,
  makeFakes,
  tempDir,
  waitFor,
} from "../../engine/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { safeSessionDefaults } from "../sessions/control.ts";
import { idempotency } from "../tools/idempotency.ts";
import { changesSummary } from "./changes.ts";
import { remoteCall } from "./index.ts";
import type { RemoteCaller, RemotePorts } from "./ports.ts";

const caller: RemoteCaller = {
  agent: new RemoteAgentIdentity({ clientId: "https://claude.test/client.json", name: "Claude" }),
  config: {
    gatewayUrl: "https://mcp.example.test",
    resource: "https://mcp.example.test/mcp",
    account: {
      issuer: "https://auth.example.test",
      personId: PersonId.make("p1"),
      login: "octocat",
      name: "The Octocat",
    },
    grant: ["read", "start", "turn"],
    link: { relayAddress: RelayAddress.make("a".repeat(22)), noiseKey: "b".repeat(43) },
    hostName: "studio",
    permissionMode: "supervised",
  },
};

const write = (repo: string, path: string, content: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};

/** 300 lines of build log, as a scripted Harness's `bun test` prints. */
const LOG = Array.from({ length: 300 }, (_, n) => `building module ${n} of 300`).join("\n");

/** Each Turn edits files in the repository, runs a noisy command and answers. */
const edits =
  (repo: string, files: (prompt: string) => Record<string, string>) =>
  (input: TurnInput): ReadonlyArray<HarnessEvent> => {
    for (const [path, content] of Object.entries(files(input.prompt))) write(repo, path, content);
    const [cursor, started, ...rest] = completesTurns()(input);

    return [
      cursor!,
      started!,
      HarnessEvent.ItemCompleted({
        turnId: input.turnId,
        item: TurnItem.cases.CommandExecution.make({
          id: `cmd-${input.turnId}`,
          startedAt: new Date().toISOString(),
          command: "bun test",
          cwd: repo,
          output: `${LOG}\n14 pass\n0 fail`,
          exitCode: 0,
          status: "completed",
        }),
      }),
      ...rest,
    ];
  };

const run = async (
  files: (prompt: string) => Record<string, string>,
  body: (
    call: (tool: string, input: typeof Schema.Json.Type) => Effect.Effect<RemoteToolResult>
  ) => Effect.Effect<void, unknown, Engine | EventStore>
) => {
  const repo = await makeRepo({ "src/index.ts": "export const one = 1;\n" });

  const layer = engineLayer({
    filename: join(tempDir(), "events.sqlite"),
    fakes: makeFakes(),
    drivers: [makeFakeDriver("codex", { onTurn: edits(repo, files) })],
    checkpoints: CheckpointsLive,
  });

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const engine = yield* Engine;
        const store = yield* EventStore;
        yield* engine.dispatch({
          commandId: cid(),
          deviceLabel: "test",
          command: Command.cases.RegisterWorkspace.make({ path: repo, name: "Polaris" }),
        });

        const ports: RemotePorts = {
          store,
          dispatch: engine.dispatch,
          harnesses: () => Effect.succeed([{ kind: "codex", ready: true, status: "ready" }]),
          models: () => Effect.succeed([]),
          defaults: safeSessionDefaults,
          idempotency: idempotency(),
          version: "0.9.2",
        };

        yield* body((tool, input) => remoteCall(ports, caller, tool, input));
      }).pipe(Effect.provide(layer))
    )
  );
};

const idle = waitFor(
  (m) => [...m.sessions.values()].every((r) => r.session.state === "idle"),
  10_000,
  "the session to finish its Turn"
);

test("session shows each changed file's +/- lines and the diff, and only the end of a command's output", async () => {
  await run(
    (prompt) =>
      prompt === "Also add a test"
        ? { "src/index.test.ts": 'test("one", () => expect(one).toBe(1));\n' }
        : { "src/index.ts": "export const one = 1;\nexport const two = 2;\n" },
    (call) =>
      Effect.gen(function* () {
        const started = yield* call("delegate", {
          workspace: "polaris",
          prompt: "Add two",
          worktree: false,
        });

        const name = started.session!.name;
        yield* idle;
        yield* call("delegate", { session: name, prompt: "Also add a test" });
        const read = yield* call("session", { session: name, wait: 10 });

        expect(read.isError).toBe(false);
        expect(read.text).toContain(
          [
            "Changes since the session started: 2 files, +2 -0.",
            "- src/index.test.ts +1 -0, added",
            "- src/index.ts +1 -0",
          ].join("\n")
        );
        expect(read.text).toContain("+export const two = 2;");
        expect(read.text).toContain('+test("one", () => expect(one).toBe(1));');
        expect(read.text).toContain(
          "$ bun test (exit 0)\n    … 299 earlier lines\n    building module 299 of 300\n    14 pass\n    0 fail"
        );
        expect(read.text).not.toContain("Diff cut to fit");
      })
  );
});

/** 30 files of 60 lines each: far more diff than one result holds. */
const BIG = Object.fromEntries(
  Array.from({ length: 30 }, (_, n) => [
    `src/generated/table${n}.ts`,
    Array.from(
      { length: 60 },
      (_, line) => `export const cell${n}_${line} = "${"x".repeat(40)}";`
    ).join("\n"),
  ])
);

test("a diff past the budget is cut with a notice, the summary stays, and file reads one cut file", async () => {
  await run(
    () => BIG,
    (call) =>
      Effect.gen(function* () {
        const started = yield* call("delegate", {
          workspace: "polaris",
          prompt: "Generate the tables",
          worktree: false,
        });

        const name = started.session!.name;
        yield* idle;
        const read = yield* call("session", { session: name });

        expect(read.isError).toBe(false);
        expect(read.text.length).toBeLessThanOrEqual(REMOTE_TOOL_TEXT_MAX);
        expect(read.text).toContain("Changes since the session started: 30 files, +1800 -0.");
        expect(read.text).toContain("- src/generated/table29.ts +60 -0, added");
        expect(read.text).toContain("Prompt: Generate the tables");
        expect(read.text).toContain("re: Generate the tables");

        const notice =
          /Diff cut to fit: (\d+) files not shown whole \((src\/generated\/table\d+\.ts)/.exec(
            read.text
          );

        expect(notice).not.toBeNull();
        const cut = notice![2]!;

        expect(read.text).toContain(
          `session {session: "${name}", file: "${cut}"} shows one file's whole diff.`
        );
        expect(read.text).not.toContain(`+++ b/${cut}`);

        const one = yield* call("session", { session: name, file: cut });

        expect(one.isError).toBe(false);
        expect(one.text).toContain(`- ${cut} +60 -0, added`);
        expect(one.text).toContain(`+++ b/${cut}`);
        expect(one.text).not.toContain("Prompt:");

        const missing = yield* call("session", { session: name, file: "src/nowhere.ts" });

        expect(missing.isError).toBe(true);
        expect(missing.findings[0]?.code).toBe("E-FILE-UNCHANGED");
        expect(missing.findings[0]?.fix).toContain("src/generated/table0.ts");
      })
  );
});

test("files another session changed in the same checkout are counted apart, even with none of its own", () => {
  expect(changesSummary({ files: [], others: 2 })).toBe(
    "Changes: none since the session started.\nNot this session's: 2 other files changed in the same checkout meanwhile."
  );
});
