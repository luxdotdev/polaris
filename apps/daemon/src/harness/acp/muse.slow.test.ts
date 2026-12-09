import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SessionId, TurnId } from "@polaris/protocol";
import { Effect, Schedule, Stream } from "effect";
import { mcpHttp } from "../../mcp/http.ts";
import { fakeCommands, workerBinding } from "../../mcp/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { harnessBinary } from "../availability/probe.ts";
import { BrowserMcp } from "../browser/index.ts";
import { attachConstellation } from "../constellation/attachment.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { MUSE } from "./harnesses.ts";

const binary = harnessBinary("muse", process.env);

const fakeServer = join(import.meta.dir, "../../cli/mcpGateway/testing/fakeServer.ts");

const stdioFixture = (log: string) => ({
  command: process.execPath,
  args: [fakeServer],
  env: { FAKE_MCP_LOG: log },
});

const useScratchSettings = (root: string, log: string, signedIn = false) => {
  const previous = process.env.XDG_CONFIG_HOME;
  const home = join(root, "config");
  const config = MUSE.configDir({ XDG_CONFIG_HOME: home }, homedir());
  mkdirSync(config, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(config, "settings.json"),
    JSON.stringify({
      schema_version: 1,
      mcpServers: {
        user_fixture: {
          ...stdioFixture(log),
          env: { FAKE_MCP_LOG: log, MUSE_USER_MCP_CANARY: "user server only" },
        },
      },
    })
  );

  if (signedIn)
    symlinkSync(
      join(MUSE.configDir(process.env, homedir()), "auth.json"),
      join(config, "auth.json")
    );
  process.env.XDG_CONFIG_HOME = home;

  return () => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  };
};

test.skipIf(binary === null)(
  "real Muse refuses a repository MCP file before startup and otherwise starts user servers",
  async () => {
    const root = newTempDir("muse-sources-", { short: true });
    const cwd = join(root, "nested");
    const project = join(root, ".mcp.json");
    const repoLog = join(root, "repo.log");
    const userLog = join(root, "user.log");
    const restoreEnv = useScratchSettings(root, userLog);

    const options = {
      sessionId: SessionId.make("muse-sources"),
      cwd,
      permissionMode: "auto" as const,
      model: null,
      effort: null,
      resumeCursor: null,
    };

    try {
      expect(Bun.spawnSync(["git", "init", "-q", root]).exitCode).toBe(0);
      mkdirSync(cwd);
      writeFileSync(
        project,
        JSON.stringify({ mcpServers: { project_fixture: stdioFixture(repoLog) } })
      );

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({
              harness: { ...MUSE, acpArgs: ["acp", "--provider", "echo", "--no-session-log"] },
              binaryPath: () => binary,
              bridgeDir: join(root, "bridge"),
            });

            const refused = yield* Effect.flip(driver.open(options));
            expect(refused.message).toContain("would load this workspace's .mcp.json");
            expect(existsSync(repoLog)).toBe(false);

            unlinkSync(project);
            yield* driver.open(options);

            const userCalls = yield* Effect.tryPromise(() => Bun.file(userLog).text()).pipe(
              Effect.retry({ times: 20, schedule: Schedule.spaced("100 millis") })
            );

            expect(userCalls).toContain("initialize");
            expect(existsSync(repoLog)).toBe(false);
          })
        ).pipe(Effect.timeout("15 seconds"))
      );
    } finally {
      restoreEnv();
      removeTempDir(root);
    }
  },
  20_000
);

// Uses the installed Muse's own sign-in and quota. The tool backends are scratch fixtures.
test.skipIf(binary === null)(
  "a real Muse turn calls MCP tools in auto and its shell does not inherit MCP env",
  async () => {
    const cwd = newTempDir("polaris-muse-", { short: true });
    const browserLog = join(cwd, "browser.log");
    const userLog = join(cwd, "user.log");
    const restoreEnv = useScratchSettings(cwd, userLog, true);

    const browser = BrowserMcp.of({ forSession: () => Effect.succeed(stdioFixture(browserLog)) });

    const fake = fakeCommands();

    try {
      const events = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const { origin } = yield* mcpHttp(fake.commands);
            const attachment = yield* attachConstellation(workerBinding, origin, fake.commands);

            const driver = yield* makeAcpDriver({
              harness: MUSE,
              binaryPath: () => binary,
              listCwd: cwd,
              bridgeDir: join(cwd, "bridge"),
              browser,
            });

            const models = yield* driver.listModels ?? Effect.succeed([]);
            expect(models.length).toBeGreaterThan(1);

            const session = yield* driver.open({
              sessionId: attachment.sessionId,
              cwd,
              permissionMode: "auto",
              model: null,
              effort: null,
              resumeCursor: null,
              constellations: [attachment],
            });

            yield* session.sendTurn({
              turnId: TurnId.make("muse-e2e"),
              attachments: [],
              model: null,
              effort: null,
              prompt: [
                "First, use the shell tool to run this exact command in the working directory (do not use the file tools):",
                "if env | cut -d= -f1 | grep -qE '^(POLARIS_ACP_MCP_.*|MUSE_USER_MCP_CANARY|FAKE_MCP_LOG)$'; then echo leaked; else echo isolated; fi > env-check.txt",
                "Then use native MCP tools: call the polaris MCP server's progress tool with note 'muse e2e', and call polaris_browser's get_title tool. Report the title.",
              ].join("\n"),
            });

            return yield* session.events.pipe(
              Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
              Stream.runCollect
            );
          }).pipe(Effect.provide(McpTokens.layer(join(cwd, "tokens.sqlite"))))
        ).pipe(Effect.timeout("120 seconds"))
      );

      expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({
        status: "completed",
        error: null,
      });
      expect(fake.calls[0]?.command._tag).toBe("WorkerProgress");
      expect(fake.calls[0]?.command).toMatchObject({ attemptId: workerBinding.attemptId });
      expect(readFileSync(browserLog, "utf8")).toContain("tools/call get_title");
      expect(readFileSync(userLog, "utf8")).toContain("initialize");
      expect(readFileSync(join(cwd, "env-check.txt"), "utf8").trim()).toBe("isolated");
      expect(events.some(HarnessEvent.$is("ApprovalRequested"))).toBe(false);
    } finally {
      restoreEnv();
      removeTempDir(cwd);
    }
  },
  130_000
);
