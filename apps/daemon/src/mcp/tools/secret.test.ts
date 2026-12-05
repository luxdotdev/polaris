import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { callClaudeTool } from "../../harness/claude/constellation.ts";
import { toolEndpoint } from "../../harness/opencode/clientMcp.ts";
import { SecretOutcome, type SecretRequestInput } from "../../secrets/requests.ts";
import { sessionTools } from "../sessions/index.ts";
import { requestSecretTool } from "./secret.ts";
import type { BoundTool, McpCallMeta } from "./shared.ts";

const INPUT = { label: "Tailscale key", reason: "For test VMs" };

/** request_secret over fake session tools that record what each request was told of its call. */
const secretTool = () => {
  const calls: Array<SecretRequestInput["call"]> = [];

  const sessions = sessionTools(
    // SAFETY: request_secret reads no history; only requestSecret is called.
    {} as Parameters<typeof sessionTools>[0],
    undefined,
    (_id, input) =>
      Effect.sync(() => {
        calls.push(input.call);

        return SecretOutcome.Declined();
      })
  );

  return { tool: requestSecretTool(SessionId.make("s"), sessions), calls };
};

/** Claude Code's in-process server, as the Agent SDK calls a handler. */
const throughClaude = async (tool: BoundTool, meta: McpCallMeta | undefined) => {
  await callClaudeTool(tool, INPUT, meta === undefined ? {} : { _meta: meta });
};

/** OpenCode's client-MCP socket: one JSON-RPC frame in, one out. */
const throughOpenCode = (tool: BoundTool, meta: McpCallMeta | undefined) =>
  new Promise<void>((resolve) => {
    const endpoint = toolEndpoint(
      { name: "polaris", tools: async () => [tool] },
      () => true
    )(() => resolve());

    const params = { name: tool.name, arguments: INPUT, ...(meta && { _meta: meta }) };
    endpoint.receive(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }));
  });

describe("request_secret tells its request which call asked (ENG-1141)", () => {
  test.each([
    [
      "Claude Code's tool-use id",
      throughClaude,
      { "claudecode/toolUseId": "toolu_1" },
      "toolu_1",
      null,
    ],
    ["Claude Code without _meta", throughClaude, undefined, null, null],
    ["an empty id", throughClaude, { "claudecode/toolUseId": "" }, null, null],
    [
      "OpenCode's calling session",
      throughOpenCode,
      { "ai.opencode/sessionID": "ses_child" },
      null,
      "ses_child",
    ],
  ] as const)("%s", async (_, through, meta, id, caller) => {
    const { tool, calls } = secretTool();

    await through(tool, meta);

    expect(calls).toEqual([{ id, arguments: INPUT, caller }]);
  });
});
