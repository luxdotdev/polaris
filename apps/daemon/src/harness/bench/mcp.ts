/**
 * A bench Turn's calls to the Polaris MCP, as Claude Code makes them: over HTTP to the URL its
 * attachment names, so the call runs the real tool, its Grant Approval and its refusals.
 */
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { type TurnId, TurnItem } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { HarnessEvent } from "../HarnessDriver.ts";

export const BenchMcpCall = Schema.Struct({ tool: Schema.String, arguments: Schema.JsonObject });

export type BenchMcpCall = typeof BenchMcpCall.Type;

/** Long enough for a test to answer the Grant Approval a call waits on. */
const CALL_TIMEOUT_MS = 120_000;

const failed = (text: string) => ({ isError: true, content: [{ type: "text", text }] });

type ToolResult = Awaited<ReturnType<Client["callTool"]>> | ReturnType<typeof failed>;

const callOver = async (url: string, call: BenchMcpCall, id: string): Promise<ToolResult> => {
  // Loaded on the first call, so a bench Turn without MCP calls never pays for the SDK client.
  const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
  ]);

  const client = new Client({ name: "polaris-bench", version: "1" });

  try {
    // SAFETY: SDK Transport differs from StreamableHTTPClientTransport only in optional sessionId.
    await client.connect(new StreamableHTTPClientTransport(new URL(url)) as Transport);

    return await client.callTool(
      // Claude Code names the call's item, so tools that check who called can find it.
      { name: call.tool, arguments: call.arguments, _meta: { "claudecode/toolUseId": id } },
      undefined,
      { timeout: CALL_TIMEOUT_MS }
    );
  } finally {
    await client.close();
  }
};

/** One call as a ToolCall item: running, then completed with the tool's result. */
export const runMcpCall = Effect.fnUntraced(function* (
  emit: (event: HarnessEvent) => Effect.Effect<unknown>,
  turnId: TurnId,
  url: string | undefined,
  call: BenchMcpCall,
  n: number
) {
  const id = `${turnId}-mcp-${n}`;

  const item = (output: ToolResult | null) =>
    TurnItem.cases.ToolCall.make({
      id,
      name: `mcp__polaris__${call.tool}`,
      input: call.arguments,
      mcp: { server: "polaris", tool: call.tool },
      output,
      status: output === null ? "running" : "completed",
    });

  yield* emit(HarnessEvent.ItemUpdated({ turnId, item: item(null) }));

  const output =
    url === undefined
      ? failed("No Polaris MCP is attached to this session.")
      : yield* Effect.tryPromise(() => callOver(url, call, id)).pipe(
          Effect.catch((error) => Effect.succeed(failed(String(error))))
        );

  yield* emit(HarnessEvent.ItemCompleted({ turnId, item: item(output) }));
});
