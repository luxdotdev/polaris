import { describe, expect, test } from "bun:test";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type SdkRequestTiming, timeSdkServers } from "./sdkServerTiming.ts";

const LIST_DELAY_MS = 40;

/** An SDK server whose tools/list answers after `LIST_DELAY_MS`, connected as the SDK does. */
const connectSlowServer = async (report: (timing: SdkRequestTiming) => void) => {
  const server = createSdkMcpServer({
    name: "probe",
    version: "1",
    tools: [tool("ping", "Ping", { x: z.string() }, async () => ({ content: [] }))],
  });

  server.instance.server.setRequestHandler(ListToolsRequestSchema, async () => {
    await Bun.sleep(LIST_DELAY_MS);

    return { tools: [] };
  });

  const started = performance.now();
  timeSdkServers({ probe: server }, () => performance.now() - started, report);

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(serverSide);
  const client = new Client({ name: "claude-code", version: "0" });
  await client.connect(clientSide);

  return client;
};

describe("timeSdkServers", () => {
  test("reports each answered request with its server, method and how long it took", async () => {
    const timings: Array<SdkRequestTiming> = [];
    const client = await connectSlowServer((timing) => timings.push(timing));

    await client.listTools();

    expect(timings.map((t) => [t.server, t.method])).toEqual([
      ["probe", "initialize"],
      ["probe", "tools/list"],
    ]);
    const list = timings.find((t) => t.method === "tools/list")!;
    expect(list.answeredMs).toBeGreaterThanOrEqual(LIST_DELAY_MS - 5);
    expect(list.askedMs).toBeGreaterThanOrEqual(timings[0]!.askedMs);
    await client.close();
  });

  test("leaves servers that are not in-process alone", () => {
    const stdio = { type: "stdio" as const, command: "agent-browser", args: ["mcp"] };

    timeSdkServers(
      { browser: stdio },
      () => 0,
      () => undefined
    );

    expect(stdio).toEqual({ type: "stdio", command: "agent-browser", args: ["mcp"] });
  });
});
