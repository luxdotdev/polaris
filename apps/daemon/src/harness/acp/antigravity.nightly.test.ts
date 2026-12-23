/**
 * A real Antigravity CLI Turn: the signed-in `agy` on this Host (its own quota), with a worker's
 * Polaris tools and a stdio browser server behind the real `polaris mcp-gateway`. Skips where agy
 * isn't installed.
 */
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ApprovalDecision, TurnId, TurnItem } from "@polaris/protocol";
import { FAKE_TITLE } from "../../cli/mcpGateway/testing/fakeServer.ts";
import { Effect, Exit, Layer, Schema, Scope, Stream } from "effect";
import { mcpHttp } from "../../mcp/http.ts";
import { fakeCommands, workerBinding } from "../../mcp/testing.ts";
import { McpTokens } from "../../mcp/tokens.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { attachConstellation } from "../constellation/attachment.ts";
import { BrowserMcp } from "../browser/index.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { makeAcpDriver } from "./AcpDriver.ts";
import { agyGatewayTool, agyPreApproved } from "./agyMcp.ts";
import { ANTIGRAVITY } from "./harnesses.ts";
import * as P from "./protocol.ts";
import { useCallerHome } from "./testing/callerHome.ts";

afterAll(useCallerHome());

const agy = Bun.which(process.env.POLARIS_ANTIGRAVITY || "agy");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const Frame = Schema.Struct({ dir: Schema.Literals(["in", "out"]), msg: Schema.String });

const Sent = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Unknown),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const Permission = Schema.Struct({ toolCall: P.ToolCallFields });

const FAKE_BROWSER = join(import.meta.dir, "../../cli/mcpGateway/testing/fakeServer.ts");

/** What went `dir` between the driver and agy, from `POLARIS_ACP_TRACE`. */
const traced = (file: string, dir: "in" | "out") =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => Schema.decodeUnknownSync(Schema.fromJsonString(Frame))(line))
    .filter((frame) => frame.dir === dir)
    .map((frame) => Schema.decodeUnknownSync(Schema.fromJsonString(Sent))(frame.msg));

test.skipIf(agy === null)(
  "full access runs agy in auto mode, Polaris allows what it still asks, and a worker's progress reaches its Constellation",
  async () => {
    const root = newTempDir("polaris-agy-", { short: true });
    const repo = join(root, "repo");
    mkdirSync(repo);
    await Bun.$`git init -q && git commit -q --allow-empty -m init`.cwd(repo);
    const trace = join(root, "trace.jsonl");
    const saved = process.env.POLARIS_ACP_TRACE;
    process.env.POLARIS_ACP_TRACE = trace;
    const scope = Effect.runSync(Scope.make());

    cleanups.push(async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));

      if (saved === undefined) delete process.env.POLARIS_ACP_TRACE;
      else process.env.POLARIS_ACP_TRACE = saved;
      removeTempDir(root);
    });

    const fake = fakeCommands();
    let statusCalls = 0;
    const status = fake.commands.status;
    fake.commands = {
      ...fake.commands,
      status: (...args) => Effect.suspend(() => ((statusCalls += 1), status(...args))),
    };
    const browserLog = join(root, "browser.log");

    const browser = BrowserMcp.of({
      forSession: () =>
        Effect.succeed({
          command: process.execPath,
          args: [FAKE_BROWSER],
          env: { FAKE_MCP_LOG: browserLog },
        }),
    });

    const tokens = McpTokens.layer(join(root, "tokens.sqlite"));
    const context = await Effect.runPromise(Layer.buildWithScope(tokens, scope));

    const provide = <A, E>(effect: Effect.Effect<A, E, McpTokens | Scope.Scope>) =>
      Effect.runPromise(effect.pipe(Effect.provide(context), Scope.provide(scope)));

    const { origin } = await provide(mcpHttp(fake.commands));
    const attachment = await provide(attachConstellation(workerBinding, origin, fake.commands));

    const program = Effect.gen(function* () {
      const driver = yield* makeAcpDriver({
        // Its own state directory: a user's saved `mcp(*)` rule would stop agy asking at all.
        harness: { ...ANTIGRAVITY, acpArgs: ["acp", "--gemini-dir", join(root, "gemini")] },
        binaryPath: () => agy,
        listCwd: root,
        bridgeDir: join(root, "bridge"),
        browser,
      });

      const models = yield* driver.listModels ?? Effect.succeed([]);

      const session = yield* driver.open({
        sessionId: attachment.sessionId,
        cwd: repo,
        permissionMode: "full-access",
        model: null,
        effort: "low",
        resumeCursor: null,
        constellations: [attachment],
      });

      yield* session.sendTurn({
        turnId: TurnId.make("t-1"),
        prompt:
          "Through the polaris MCP server: search for the tools, then in one call run polaris.status (no arguments), polaris_browser.get_title and polaris.progress with note 'agy e2e'. Then reply with the page title you got and nothing else.",
        attachments: [],
        model: null,
        effort: null,
      });

      const events = yield* session.events.pipe(
        // Nothing should ask: answer Deny so a stray request ends the Turn instead of hanging it.
        Stream.tap((event) =>
          HarnessEvent.$is("ApprovalRequested")(event)
            ? session.respond(event.requestId, ApprovalDecision.cases.Deny.make({ reason: null }))
            : Effect.void
        ),
        Stream.takeUntil(HarnessEvent.$is("TurnEnded")),
        Stream.runCollect
      );

      return { models, events: Array.from(events) };
    });

    const { models, events } = await Effect.runPromise(Effect.scoped(program));

    expect(models.length).toBeGreaterThan(0);
    expect(models[0]?.efforts).toEqual(["low", "medium", "high", "xhigh"]);
    expect(events.filter(HarnessEvent.$is("ApprovalRequested"))).toEqual([]);
    expect(events.find(HarnessEvent.$is("TurnEnded"))).toMatchObject({ status: "completed" });
    // polaris.status and every browser tool were past agy's budget as separate servers.
    expect(statusCalls).toBeGreaterThan(0);
    expect(readFileSync(browserLog, "utf8")).toContain("tools/call get_title");
    expect(JSON.stringify(events.filter(HarnessEvent.$is("ItemCompleted")))).toContain(FAKE_TITLE);

    // Each tool in the batch is its own item, named as on the other Harnesses.
    const tools = events
      .filter(HarnessEvent.$is("ItemCompleted"))
      .map((event) => event.item)
      .filter(TurnItem.guards.ToolCall);

    const ran = new Set(tools.map((item) => item.name));

    expect(
      ["polaris.status", "polaris_browser.get_title", "polaris.progress"].filter((n) => !ran.has(n))
    ).toEqual([]);
    expect(fake.calls.length).toBeGreaterThan(0);
    expect(fake.calls[0]?.command).toMatchObject({ attemptId: workerBinding.attemptId });

    const sent = traced(trace, "out");
    // agy's auto still asks for MCP tools that aren't read-only; Polaris allowed them itself.
    const asked = traced(trace, "in").filter((m) => m.method === "session/request_permission");
    expect(asked.length).toBeGreaterThan(0);

    // search and describe are pre-approved when agy asks for them; this call's targets aren't.
    const verdicts = asked.map((m) => {
      const { toolCall } = Schema.decodeUnknownSync(Permission)(m.params);
      const allowed = agyPreApproved(toolCall, new Set(["polaris"]));

      return [agyGatewayTool(toolCall)?.tool, allowed];
    });

    expect(verdicts).toContainEqual(["call", false]);
    expect(verdicts.filter(([tool, allowed]) => allowed !== (tool !== "call"))).toEqual([]);
    expect(
      asked.map((m) => sent.find((r) => r.id === m.id && r.method === undefined)?.result)
    ).toEqual(asked.map(() => ({ outcome: { outcome: "selected", optionId: "allow" } })));

    const configs = sent
      .filter((m) => m.method === "session/set_config_option")
      .map((m) => m.params);

    const chosen = configs.map((params) => `${String(params?.configId)}=${String(params?.value)}`);

    expect(chosen).toContain("mode=auto");
    expect(chosen).toContain("thought_level=low");
    const opened = sent.findLast((m) => m.method === "session/new")?.params;

    const entries = Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ name: Schema.String, args: Schema.Array(Schema.String) }))
    )(opened?.mcpServers);

    expect(entries.map((entry) => [entry.name, entry.args.at(-2)])).toEqual([
      ["polaris", "mcp-gateway"],
    ]);
    expect(JSON.stringify(opened?.mcpServers)).not.toContain("127.0.0.1");
  },
  300_000
);
