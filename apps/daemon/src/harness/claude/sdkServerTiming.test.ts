import { describe, expect, test } from "bun:test";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type SdkRequestTiming, timeSdkServers } from "./sdkServerTiming.ts";

const LIST_DELAY_MS = 40;

/** An SDK server whose clock advances by `LIST_DELAY_MS` during tools/list, connected as the SDK does. */
const connectTimedServer = async (report: (timing: SdkRequestTiming) => void) => {
  let elapsed = 10;

  const server = createSdkMcpServer({
    name: "probe",
    version: "1",
    tools: [tool("ping", "Ping", { x: z.string() }, async () => ({ content: [] }))],
  });

  server.instance.server.setRequestHandler(ListToolsRequestSchema, async () => {
    elapsed += LIST_DELAY_MS;

    return { tools: [] };
  });

  timeSdkServers({ probe: server }, () => elapsed, report);

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(serverSide);
  const client = new Client({ name: "claude-code", version: "0" });
  await client.connect(clientSide);

  return {
    client,
    advance: (ms: number) => {
      elapsed += ms;
    },
    close: async () => {
      await client.close();
      await server.instance.close();
    },
  };
};

describe("timeSdkServers", () => {
  test("reports each answered request with its server, method and how long it took", async () => {
    const timings: Array<SdkRequestTiming> = [];
    const connected = await connectTimedServer((timing) => timings.push(timing));

    try {
      connected.advance(15);
      await connected.client.listTools();

      expect(timings).toEqual([
        { server: "probe", method: "initialize", askedMs: 10, answeredMs: 0 },
        { server: "probe", method: "tools/list", askedMs: 25, answeredMs: LIST_DELAY_MS },
      ]);
    } finally {
      await connected.close();
    }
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
