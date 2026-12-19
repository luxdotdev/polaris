import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SessionId, TurnId } from "@polaris/protocol";
import { Effect, Result, Schedule, Schema, Stream } from "effect";
import { mcpHttp } from "../../mcp/http.ts";
import { fakeCommands, workerBinding } from "../../mcp/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { harnessBinary } from "../availability/probe.ts";
import { BrowserMcp } from "../browser/index.ts";
import { attachConstellation } from "../constellation/attachment.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { MUSE, MUSE_PROCESS_ENV } from "./harnesses.ts";
import { requireMuseWorkspace } from "./museTrust.ts";
import { scratchMuseConfig } from "./testing/museTrust.ts";

const binary = harnessBinary("muse", process.env);

const fakeServer = join(import.meta.dir, "../../cli/mcpGateway/testing/fakeServer.ts");

const stdioFixture = (log: string) => ({
  command: process.execPath,
  args: [fakeServer],
  env: { FAKE_MCP_LOG: log },
});

const useScratchSettings = (root: string, log: string, signedIn = false) => {
  const auth = join(MUSE.configDir(process.env, homedir()), "auth.json");
  const config = scratchMuseConfig(root);
  writeFileSync(
    join(config.dir, "settings.json"),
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

  if (signedIn) symlinkSync(auth, join(config.dir, "auth.json"));

  return config;
};

test.skipIf(binary === null)(
  "real Muse opens only after folder trust and still refuses a repository MCP file",
  async () => {
    const root = newTempDir("muse-sources-", { short: true });
    const cwd = join(root, "nested");
    const project = join(root, ".mcp.json");
    const userLog = join(root, "user.log");
    const config = useScratchSettings(root, userLog);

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
      mkdirSync(join(root, ".muse"));
      writeFileSync(join(root, ".muse", "hooks.json"), '{"hooks":{}}');

      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const driver = yield* makeAcpDriver({
              harness: { ...MUSE, acpArgs: ["acp", "--provider", "echo", "--no-session-log"] },
              binaryPath: () => binary,
              bridgeDir: join(root, "bridge"),
            });

            const untrusted = yield* Effect.flip(driver.open(options));
            expect(untrusted.message).toContain("hasn't been trusted for this folder");
            expect(existsSync(userLog)).toBe(false);

            config.trust(root);
            writeFileSync(project, "{}");
            const refused = yield* Effect.flip(driver.open(options));
            expect(refused.message).toContain("would load this workspace's .mcp.json");

            unlinkSync(project);
            yield* driver.open(options);

            const userCalls = yield* Effect.tryPromise(() => Bun.file(userLog).text()).pipe(
              Effect.retry({ times: 20, schedule: Schedule.spaced("100 millis") })
            );

            expect(userCalls).toContain("initialize");
          })
        ).pipe(Effect.timeout("15 seconds"))
      );
    } finally {
      config.restore();
      removeTempDir(root);
    }
  },
  20_000
);

const decodeSkills = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      skills: Schema.Array(Schema.Struct({ id: Schema.String })),
    })
  )
);

const trustMarker = (cwd: string) => {
  const dir = join(cwd, ".agents", "skills", "f3-trust-marker");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "SKILL.md"),
    "---\nname: f3-trust-marker\ndescription: Synthetic trust marker.\n---\nFixture.\n"
  );
};

test.skipIf(binary === null || process.platform === "win32")(
  "Polaris and real Muse agree about checkout, worktree, alias, and explicit folder trust",
  async () => {
    const root = realpathSync(newTempDir("muse-trust-parity-", { short: true }));
    const config = scratchMuseConfig(root);
    const repo = join(root, "repo");
    const nested = join(repo, "nested");
    const worktree = join(root, "worktree");
    const alias = join(root, "alias");
    const plain = join(root, "plain");
    const plainChild = join(plain, "nested");

    const git = (...args: string[]) =>
      expect(Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args]).exitCode).toBe(0);

    const verify = async (cwd: string, trusted: boolean) => {
      const skills = Bun.spawnSync(
        [binary ?? "muse", "skills", "list", "--source", "project", "--workspace", cwd, "--json"],
        {
          env: { ...process.env, ...MUSE_PROCESS_ENV },
        }
      );

      expect(skills.exitCode).toBe(0);
      expect(
        decodeSkills(skills.stdout.toString()).skills.some(({ id }) => id === "f3-trust-marker")
      ).toBe(trusted);
      expect(
        Result.isSuccess(await Effect.runPromise(Effect.result(requireMuseWorkspace(cwd))))
      ).toBe(trusted);
    };

    try {
      git("init", "-q", repo);
      git(
        "-C",
        repo,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "Fixture"
      );
      git("-C", repo, "worktree", "add", "-q", "--detach", worktree);

      for (const folder of [repo, nested, worktree, plain, plainChild]) trustMarker(folder);
      symlinkSync(repo, alias, "dir");

      config.trust(repo);
      await verify(nested, true);
      await verify(alias, true);
      await verify(worktree, false);
      config.trust(worktree);
      await verify(worktree, true);
      config.trust(plain);
      await verify(plainChild, false);

      writeFileSync(
        config.trustFile,
        JSON.stringify({
          schema_version: 1,
          projects: { [repo]: { decision: "trusted" }, [nested]: { decision: "untrusted" } },
        })
      );
      await verify(nested, false);
    } finally {
      config.restore();
      removeTempDir(root);
    }
  },
  20_000
);

const envProbe = [
  "if ! exported=$(env); then echo probe-failed;",
  'else printf "%s\\n" "$exported" | grep -qE \'^(POLARIS_ACP_MCP_[^=]*|MUSE_USER_MCP_CANARY|FAKE_MCP_LOG)=\';',
  "case $? in 0) echo leaked;; 1) echo isolated;; *) echo probe-failed;; esac; fi",
].join(" ");

test.skipIf(process.platform === "win32")(
  "the shell env check does not report isolation when env fails",
  () => {
    const probe = "env() { return 2; }; " + envProbe;
    expect(Bun.spawnSync(["sh", "-c", probe]).stdout.toString().trim()).toBe("probe-failed");
  }
);

// Uses the installed Muse's own sign-in and quota. The tool backends are scratch fixtures.
test.skipIf(binary === null)(
  "a real Muse turn calls MCP tools in auto and its shell does not inherit MCP env",
  async () => {
    const cwd = newTempDir("polaris-muse-", { short: true });
    const browserLog = join(cwd, "browser.log");
    const userLog = join(cwd, "user.log");
    const config = useScratchSettings(cwd, userLog, true);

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
              listCwd: join(cwd, "model-listing"),
              bridgeDir: join(cwd, "bridge"),
              browser,
            });

            const models = yield* driver.listModels ?? Effect.succeed([]);
            expect(models.length).toBeGreaterThan(1);

            config.trust(cwd);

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
                `${envProbe} > env-check.txt`,
                "Then use native MCP tools: call the polaris MCP server's progress tool with note 'muse e2e', and use polaris_browser's call tool with calls: [{tool: 'polaris_browser.get_title'}]. Report the title.",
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
      config.restore();
      removeTempDir(cwd);
    }
  },
  130_000
);
