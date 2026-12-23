import { expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import type { OpenOptions } from "../HarnessDriver.ts";
import type { BridgeFiles } from "./bridgeFiles.ts";
import { ANTIGRAVITY, COPILOT } from "./harnesses.ts";
import { acpMcpServers } from "./mcpServers.ts";

const sessionId = SessionId.make("s1");

const entry = (name: string) => Effect.succeed({ name, command: "polaris", args: [], env: [] });

const bridge: BridgeFiles = {
  hold: (_sessionId, name) => entry(name),
  holdStdio: (_sessionId, server) => Effect.succeed(server),
  holdGateway: () => entry("polaris"),
};

const options: OpenOptions = {
  sessionId,
  cwd: "/tmp/project",
  model: null,
  effort: null,
  permissionMode: "auto",
  constellation: {
    sessionId,
    url: "http://127.0.0.1:1/mcp/test",
    instructions: "Call mcp__polaris__claim.",
    tools: [{ name: "claim", description: "", inputSchema: {} }],
  },
};

const contextFor = (harness: typeof ANTIGRAVITY) =>
  Effect.runPromise(
    Effect.scoped(acpMcpServers(bridge, {}, harness, options)).pipe(Effect.map((s) => s.context))
  );

test("only a Harness behind the gateway is told how to reach a tool the context names", async () => {
  expect(await contextFor(ANTIGRAVITY)).toContain("pass <server>.<tool> to call");
  expect(await contextFor(COPILOT)).not.toContain("pass <server>.<tool> to call");
});
