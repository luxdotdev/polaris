import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Deferred, Effect } from "effect";
import { callClaudeTool } from "../../harness/claude/constellation.ts";
import { toolEndpoint } from "../../harness/opencode/clientMcp.ts";
import { SecretOutcome, type SecretRequestInput } from "../../secrets/requests.ts";
import { sessionTools } from "../sessions/index.ts";
import { idempotency } from "./idempotency.ts";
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

  return { tool: requestSecretTool(SessionId.make("s"), sessions, idempotency()), calls };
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

describe("request_secret acts once per requestId (ENG-1236)", () => {
  /** A card that stays open until `answer` saves the secret. */
  const pendingCard = () => {
    const answer = Deferred.makeUnsafe<SecretOutcome>();
    let opened = 0;

    const sessions = sessionTools(
      // SAFETY: request_secret reads no history; only requestSecret is called.
      {} as Parameters<typeof sessionTools>[0],
      undefined,
      () =>
        Effect.suspend(() => {
          opened += 1;

          return Deferred.await(answer);
        })
    );

    return {
      tool: requestSecretTool(SessionId.make("s"), sessions, idempotency()),
      opened: () => opened,
      save: () => Effect.runSync(Deferred.succeed(answer, SecretOutcome.Saved({ file: "/k" }))),
    };
  };

  test("a retry while the card is open waits on it instead of opening another", async () => {
    const card = pendingCard();
    const first = card.tool.call({ ...INPUT, requestId: "key-1" });
    const retry = card.tool.call({ ...INPUT, requestId: "key-1" });

    await Bun.sleep(5);
    card.save();
    const results = await Promise.all([first, retry]);

    expect(card.opened()).toBe(1);
    expect(results.map((result) => result.content[0]?.text.split("\n")[0])).toEqual([
      "Saved. The secret is in /k, readable by your commands for 24 hours.",
      "Saved. The secret is in /k, readable by your commands for 24 hours.",
    ]);
  });

  test("a different requestId opens its own card", async () => {
    const card = pendingCard();
    const first = card.tool.call({ ...INPUT, requestId: "key-1" });
    const other = card.tool.call({ ...INPUT, requestId: "key-2" });

    await Bun.sleep(5);
    card.save();
    await Promise.all([first, other]);

    expect(card.opened()).toBe(2);
  });
});
