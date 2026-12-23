/**
 * One real Turn on the installed, signed-in Cursor CLI (its own quota): a worker's Polaris tools
 * reach it through the real bridge, `progress` is asked and lands, `visualize` runs unasked.
 * Skipped where `cursor-agent` is missing or signed out. `POLARIS_ACP_TRACE=<file>` logs frames.
 */
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ApprovalDecision, TurnId } from "@polaris/protocol";
import { Effect, Exit, Scope, Stream } from "effect";
import { mcpHttp } from "../../mcp/http.ts";
import { fakeCommands, workerBinding } from "../../mcp/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { attachConstellation } from "../constellation/attachment.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { CURSOR } from "./harnesses.ts";
import { useCallerHome } from "./testing/callerHome.ts";

afterAll(useCallerHome());

const binary = process.env.POLARIS_CURSOR || Bun.which(CURSOR.binary);

const signedIn =
  binary !== null &&
  /^\W*logged in/im.test(
    Bun.spawnSync([binary, "status"], { env: process.env, stdin: "ignore" }).stdout.toString()
  );

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const PROMPT = [
  "Use the polaris MCP server's tools. First call its `progress` tool with note `cursor e2e`.",
  "Then call its `visualize` tool with title `e2e` and html `<p>hi</p>`.",
  "Do not run shell commands or edit files. Then reply with exactly the word pong.",
].join(" ");

test.skipIf(!signedIn)(
  "a real Cursor CLI Turn reaches the worker's tools through the bridge",
  async () => {
    const root = newTempDir("polaris-cursor-e2e-", { short: true });
    const repo = join(root, "repo");
    mkdirSync(repo);
    await Bun.$`git init -q && git commit -q --allow-empty -m init`.cwd(repo);
    cleanups.push(() => removeTempDir(root));

    const scope = Effect.runSync(Scope.make());
    cleanups.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
    const fake = fakeCommands();
    const tokens = McpTokens.layer(join(root, "tokens.sqlite"));

    const program = Effect.gen(function* () {
      const { origin } = yield* mcpHttp(fake.commands);
      const attachment = yield* attachConstellation(workerBinding, origin, fake.commands);

      const driver = yield* makeAcpDriver({
        harness: CURSOR,
        binaryPath: () => binary,
        bridgeDir: join(root, "bridge"),
      });

      const session = yield* driver.open({
        sessionId: attachment.sessionId,
        cwd: repo,
        permissionMode: "auto-edits",
        model: "composer-2.5[fast=true]",
        effort: null,
        resumeCursor: null,
        constellations: [attachment],
      });

      yield* session.sendTurn({
        turnId: TurnId.make("turn-1"),
        prompt: PROMPT,
        attachments: [],
        model: "composer-2.5[fast=true]",
        effort: null,
      });

      return yield* session.events.pipe(
        Stream.tap((event) =>
          HarnessEvent.$is("ApprovalRequested")(event)
            ? session.respond(
                event.requestId,
                event.title.includes("progress")
                  ? ApprovalDecision.cases.Allow.make({ remember: false })
                  : ApprovalDecision.cases.Deny.make({ reason: null })
              )
            : Effect.void
        ),
        Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
        Stream.runCollect
      );
    }).pipe(Effect.provide(tokens));

    const events = Array.from(await Effect.runPromise(Scope.provide(program, scope)));
    const asked = events.filter(HarnessEvent.$is("ApprovalRequested")).map((e) => e.title);

    console.log(`asked: ${JSON.stringify(asked)}; ${events.map((e) => e._tag).join(" ")}`);
    expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({ status: "completed" });
    expect(asked).toContain("polaris-progress: progress");
    expect(asked.filter((title) => title.includes("visualize"))).toEqual([]);
    expect(fake.calls.map((call) => call.command._tag)).toEqual(["WorkerProgress"]);

    const completed = events.filter(HarnessEvent.$is("ItemCompleted")).map((e) => e.item);
    // The visualize call ran: Cursor asked, and Polaris allowed it without the user.
    expect(JSON.stringify(completed)).toContain("polaris: visualize");
  },
  240_000
);
