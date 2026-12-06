import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { SessionId } from "@polaris/protocol";
import type { BoundTool } from "../../mcp/tools.ts";
import { claudeConstellationOptions } from "./constellation.ts";

const tool = (name: string, call: () => void = () => {}): BoundTool => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
  call: async () => {
    call();

    return { content: [{ type: "text", text: "ok" }] };
  },
});

test("a call that rebinds the session (a plan start) sends tools/list_changed before it returns (ENG-1235)", async () => {
  let started = false;
  const plan = tool("plan", () => (started = true));
  const listTools = async () => (started ? [plan, tool("dispatch")] : [plan]);

  const server = claudeConstellationOptions([
    {
      sessionId: SessionId.make("plain"),
      instructions: "",
      url: "http://127.0.0.1/mcp/x",
      tools: [plan],
      listTools,
    },
  ]).mcpServers?.polaris;

  if (server === undefined || server.type !== "sdk") throw new Error("Missing SDK server");
  const client = new Client({ name: "eng-1235", version: "1" });
  let changed = 0;
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => void changed++);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(remote);
  await client.connect(local);

  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["plan"]);
    await client.callTool({ name: "plan", arguments: {} });
    // The notification and the result share one ordered in-memory channel.
    expect(changed).toBe(1);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["plan", "dispatch"]);
  } finally {
    await client.close();
  }
});
