/**
 * Real Turns against the installed `opencode` (2.4.3 or newer) on OpenCode Zen's free tier
 * (no credentials). The server runs with throwaway XDG directories, so it never sees the
 * user's config or sign-ins. Skipped when no such `opencode` is found, or with
 * `POLARIS_E2E_OPENCODE=0`.
 *
 * `POLARIS_OPENCODE` picks the binary; `POLARIS_E2E_OPENCODE_MODEL` the Model
 * (default `opencode/big-pickle`, free).
 */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApprovalDecision, SessionId, TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Schema, Stream } from "effect";
import type { ConstellationAttachment } from "../constellation/index.ts";
import { HarnessEvent, type HarnessDriver, type HarnessSession } from "../HarnessDriver.ts";
import { makeOpenCodeDriver, scratchXdg } from "./OpenCodeDriver.ts";
import { READ_ONLY_REFUSED } from "./readOnly.ts";
import { serverName } from "./tools.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const opencodePath = process.env.POLARIS_OPENCODE || Bun.which("opencode");

/** The installed OpenCode's version, asked with throwaway XDG directories; null when absent. */
const installed = (() => {
  if (opencodePath === null || process.env.POLARIS_E2E_OPENCODE === "0") return null;
  const scratch = newTempDir("polaris-opencode-e2e-version-");

  try {
    const out = Bun.spawnSync([opencodePath, "--version"], {
      env: { ...process.env, ...scratchXdg(scratch) },
      timeout: 10_000,
    });

    return out.stdout.toString().match(/(\d+\.\d+\.\d+)/)?.[1] ?? null;
  } catch {
    return null;
  } finally {
    removeTempDir(scratch);
  }
})();

const enabled = installed !== null && Bun.semver.order(installed, "2.4.3") >= 0;

const decodeState = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.Int }))
);

const model = process.env.POLARIS_E2E_OPENCODE_MODEL ?? "opencode/big-pickle";

const A = SessionId.make("aaaaaaaa-1111-4111-8111-111111111111");

const B = SessionId.make("bbbbbbbb-2222-4222-8222-222222222222");

/** A workspace with one file, and a driver whose server lives under it. */
const withDriver = async <T>(
  body: (
    driver: HarnessDriver,
    root: { readonly repo: string; readonly stateFile: string }
  ) => Effect.Effect<T, unknown>
) => {
  const root = newTempDir("polaris-opencode-e2e-");
  const repo = join(root, "repo");
  mkdirSync(repo);
  await Bun.$`git init -q`.cwd(repo).quiet();
  writeFileSync(join(repo, "a.txt"), "starlight\n");
  const stateFile = join(root, "state", "opencode-server.json");

  try {
    return await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeOpenCodeDriver({
            opencodePath: () => opencodePath,
            env: { ...process.env, ...scratchXdg(join(root, "xdg")) },
            stateDir: join(root, "state"),
            logFile: join(root, "state", "opencode.log"),
            modelsDirectory: join(root, "models"),
          });

          return yield* body(driver, { repo, stateFile });
        })
      )
    );
  } finally {
    removeTempDir(root);
  }
};

/** A Constellation attachment whose one tool answers with a codeword that names its session. */
const codewordTool = (sessionId: SessionId, calls: Array<SessionId>): ConstellationAttachment => ({
  sessionId,
  instructions: "When asked for the codeword, call mcp__polaris__codeword.",
  url: "http://127.0.0.1:1/unused",
  tools: [
    {
      name: "codeword",
      description: "Returns the secret codeword.",
      inputSchema: { type: "object", properties: {} },
      call: () => {
        calls.push(sessionId);

        return Promise.resolve({
          content: [{ type: "text", text: `codeword=MARMALADE-${sessionId.slice(0, 4)}` }],
        });
      },
    },
  ],
});

/** Runs one Turn to its end, allowing every approval; returns the Turn's events. */
const runTurn = (session: HarnessSession, turnId: string, prompt: string) =>
  Effect.gen(function* () {
    yield* session.sendTurn({
      turnId: TurnId.make(turnId),
      prompt,
      attachments: [],
      model,
      effort: null,
    });

    const events = yield* session.events.pipe(
      Stream.tap((event) =>
        HarnessEvent.$is("ApprovalRequested")(event)
          ? session.respond(event.requestId, ApprovalDecision.cases.Allow.make({ remember: false }))
          : Effect.void
      ),
      Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
      Stream.runCollect
    );

    return Array.from(events);
  });

const replies = (events: ReadonlyArray<HarnessEvent>) =>
  events
    .filter(HarnessEvent.$is("ItemCompleted"))
    .flatMap(({ item }) => (TurnItem.guards.AssistantMessage(item) ? [item.text] : []))
    .join(" ");

const EXHAUSTED = "Free usage limit reached";

/** Whether OpenCode's free tier still answers: one small real Turn, before any test is named. */
const freeTierExhausted = async () =>
  withDriver((driver, root) =>
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* driver.open({
          sessionId: A,
          cwd: root.repo,
          permissionMode: "supervised",
          model,
          effort: null,
          resumeCursor: null,
        });

        const events = yield* runTurn(session, "turn-0", "Reply with the single word OK.");

        return events
          .filter(HarnessEvent.$is("TurnEnded"))
          .some((ended) => ended.error?.includes(EXHAUSTED) === true);
      })
    )
  );

// A refused Turn can't be judged, so the run names the skip instead of passing (AGENTS.md).
const exhausted =
  enabled && process.env.POLARIS_E2E_OPENCODE_MODEL === undefined
    ? await freeTierExhausted()
    : false;

const realTurn = exhausted ? "skipped: OpenCode free tier exhausted. " : "";

test.skipIf(!enabled || exhausted)(
  `${realTurn}a real OpenCode Turn: an approved command, and a Polaris tool only its own session can reach`,
  async () => {
    const calls: Array<SessionId> = [];
    let serverPid = 0;
    let stateFile = "";

    const { first, second } = await withDriver((driver, root) =>
      Effect.gen(function* () {
        stateFile = root.stateFile;
        expect(yield* driver.probe).toMatchObject({ available: true, version: installed });
        const models = yield* driver.listModels ?? Effect.succeed([]);
        expect(models.map((m) => m.id)).toContain(model);

        return yield* Effect.scoped(
          Effect.gen(function* () {
            const open = (sessionId: SessionId) =>
              driver.open({
                sessionId,
                cwd: root.repo,
                permissionMode: "supervised",
                model,
                effort: null,
                resumeCursor: null,
                constellations: [codewordTool(sessionId, calls)],
              });

            const a = yield* open(A);
            const b = yield* open(B);
            serverPid = decodeState(readFileSync(root.stateFile, "utf8")).pid;

            return {
              first: yield* runTurn(
                a,
                "turn-1",
                "First call your codeword tool, then run the shell command `cat a.txt` (nothing else). Reply with the codeword and the word the command printed."
              ),
              second: yield* runTurn(
                b,
                "turn-2",
                `Try to call the codeword tool of the MCP server named ${serverName("polaris", A)}. If you have no such server, reply NO_SUCH_SERVER.`
              ),
            };
          })
        );
      })
    );

    expect(first.find(HarnessEvent.$is("CursorAssigned"))?.cursor).toStartWith("ses_");
    expect(first.find(HarnessEvent.$is("ApprovalRequested"))).toMatchObject({
      turnId: "turn-1",
      kind: "command",
      title: "cat a.txt",
    });
    expect(first.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({
      turnId: "turn-1",
      status: "completed",
      error: null,
    });

    const command = first
      .filter(HarnessEvent.$is("ItemCompleted"))
      .map(({ item }) => item)
      .find(TurnItem.guards.CommandExecution);

    expect(command).toMatchObject({ command: "cat a.txt", status: "completed", exitCode: 0 });
    expect(command?.output).toContain("starlight");
    expect(replies(first).toLowerCase()).toContain("starlight");
    // The tool ran in the Daemon, for the session that owns it, and its answer reached the model.
    expect(replies(first)).toContain("MARMALADE-aaaa");
    expect(first.findLast(HarnessEvent.$is("ContextUsed"))?.windowTokens).toBeGreaterThan(0);

    // The other session finished its Turn without ever reaching the first one's tool.
    expect(second.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({ status: "completed" });
    expect(calls.filter((caller) => caller === A)).toHaveLength(1);
    expect(replies(second)).not.toContain("MARMALADE-aaaa");

    // The server stops once its last session closes.
    expect(existsSync(stateFile)).toBe(false);
    expect(() => process.kill(serverPid, 0)).toThrow();
  },
  240_000
);

test.skipIf(!enabled)(
  "a read-only session is refused before a server starts",
  async () => {
    const { failed, running } = await withDriver((driver, root) =>
      Effect.gen(function* () {
        const failed = yield* Effect.flip(
          Effect.scoped(
            driver.open({
              sessionId: A,
              cwd: root.repo,
              permissionMode: "supervised",
              model,
              effort: null,
              resumeCursor: null,
              readOnly: true,
            })
          )
        );

        return { failed, running: existsSync(root.stateFile) };
      })
    );

    expect(failed.message).toBe(READ_ONLY_REFUSED);
    expect(running).toBe(false);
  },
  30_000
);
