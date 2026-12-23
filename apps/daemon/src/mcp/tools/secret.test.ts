import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Deferred, Effect, type Schema } from "effect";
import { callClaudeTool } from "../../harness/claude/constellation.ts";
import { toolEndpoint } from "../../harness/opencode/clientMcp.ts";
import { SecretOutcome, type SecretRequestInput } from "../../secrets/requests.ts";
import { sessionTools } from "../sessions/index.ts";
import { fakeCommands, workerBinding } from "../testing.ts";
import { idempotency } from "./idempotency.ts";
import { attachSessionTools, constellationTools } from "./index.ts";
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
  /** Cards answered with `answers` in turn, each held open until `release`; catalogs built per call. */
  const cards = (answers: ReadonlyArray<SecretOutcome>) => {
    const gate = Deferred.makeUnsafe<void>();
    const firstOpened = Deferred.makeUnsafe<void>();
    const opened: Array<SecretRequestInput["call"]> = [];

    const sessions = sessionTools(
      // SAFETY: request_secret reads no history; only requestSecret is called.
      {} as Parameters<typeof sessionTools>[0],
      undefined,
      (_id, input) =>
        Effect.suspend(() => {
          opened.push(input.call);
          Deferred.doneUnsafe(firstOpened, Effect.void);
          const answer = answers[opened.length - 1] ?? SecretOutcome.Declined();

          return Deferred.await(gate).pipe(Effect.as(answer));
        })
    );

    const { commands } = fakeCommands();
    attachSessionTools(commands, sessions);

    // As over HTTP and in Harnesses: every call reads the catalog afresh.
    const call = (input: typeof Schema.Json.Type) =>
      constellationTools(workerBinding, commands)
        .find((tool) => tool.name === "request_secret")!
        .call(input);

    return {
      call,
      opened,
      firstOpened: Deferred.await(firstOpened),
      release: () => Effect.runSync(Deferred.succeed(gate, undefined)),
    };
  };

  const SAVED = SecretOutcome.Saved({ file: "/k" });

  const first = (result: { readonly content: ReadonlyArray<{ readonly text: string }> }) =>
    result.content[0]?.text.split("\n")[0];

  test("a retry from a fresh catalog while the card is open waits on it", async () => {
    // A timeout isn't cached: a retry that misses the open card sees the distinct second answer.
    const card = cards([SecretOutcome.TimedOut(), SAVED]);
    const input = { ...INPUT, requestId: "key-1", timeoutSeconds: 30 };
    const original = card.call(input);
    const calls = [original];

    try {
      await Promise.race([
        Effect.runPromise(card.firstOpened),
        original.then(() => {
          throw new Error("request_secret answered before opening its card");
        }),
      ]);
      calls.push(card.call(input));
      expect(card.opened).toHaveLength(1);
    } finally {
      card.release();
      await Promise.allSettled(calls);
    }

    const timeout = "No answer in 30 seconds; the request was withdrawn.";
    expect((await Promise.all(calls)).map(first)).toEqual([timeout, timeout]);
    expect(card.opened).toHaveLength(1);
  });

  test("a retry after the user answered gets that answer and opens no card", async () => {
    const card = cards([SAVED, SAVED]);
    card.release();
    await card.call({ ...INPUT, requestId: "key-1" });
    const retry = await card.call({ ...INPUT, requestId: "key-1" });

    expect(card.opened).toHaveLength(1);
    expect(first(retry)).toBe(
      "Saved. The secret is in /k, readable by your commands for 24 hours."
    );
  });

  test("a card that timed out asks again; another requestId asks on its own", async () => {
    const card = cards([SecretOutcome.TimedOut(), SAVED, SAVED]);
    card.release();
    await card.call({ ...INPUT, requestId: "key-1" });
    await card.call({ ...INPUT, requestId: "key-1" });
    await card.call({ ...INPUT, requestId: "key-2" });

    expect(card.opened).toHaveLength(3);
  });

  test("the request is told the arguments as sent, requestId included, to find its ToolCall", async () => {
    const card = cards([SAVED]);
    card.release();
    await card.call({ ...INPUT, requestId: "key-1" });

    expect(card.opened.map((call) => call.arguments)).toEqual([{ ...INPUT, requestId: "key-1" }]);
  });
});
