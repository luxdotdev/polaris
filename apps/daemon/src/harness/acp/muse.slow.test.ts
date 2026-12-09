import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TurnId } from "@polaris/protocol";
import { Effect, Stream } from "effect";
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

// Uses the installed Muse's own sign-in and quota. The tool backends are scratch fixtures.
test.skipIf(binary === null)(
  "a real Muse Turn calls the Polaris bridge and a stdio server",
  async () => {
    const cwd = newTempDir("polaris-muse-", { short: true });
    const browserLog = join(cwd, "browser.log");

    const browser = BrowserMcp.of({
      forSession: () =>
        Effect.succeed({
          command: process.execPath,
          args: [join(import.meta.dir, "../../cli/mcpGateway/testing/fakeServer.ts")],
          env: { FAKE_MCP_LOG: browserLog },
        }),
    });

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
              permissionMode: "full-access",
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
              prompt:
                "Call the polaris MCP server's progress tool with note 'muse e2e'. Then call polaris_browser's get_title tool and report its result. Use the native MCP tools; do not run shell commands or edit files.",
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
    } finally {
      removeTempDir(cwd);
    }
  },
  130_000
);
