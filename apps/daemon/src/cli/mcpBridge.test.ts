import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { tempDir } from "../platform/tempDir.testing.ts";
import { type BridgeIO, runMcpBridge } from "./mcpBridge.ts";

const Request = Schema.Struct({
  id: Schema.optional(Schema.Number),
  method: Schema.String,
  params: Schema.optional(Schema.Struct({ requestId: Schema.optional(Schema.Number) })),
});

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(Request));

const stops: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

/** A loopback MCP endpoint: `slow` never answers until its request is aborted. */
const endpoint = () => {
  const aborted: Array<number | undefined> = [];
  const seen: Array<string> = [];

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      if (new URL(request.url).pathname !== "/mcp/secret-token")
        return new Response(null, { status: 401 });
      const message = decodeRequest(await request.text());
      seen.push(message.method);

      if (message.id === undefined) return new Response(null, { status: 202 });

      if (message.method === "slow")
        await new Promise<void>((resolve) => {
          request.signal.addEventListener("abort", () => {
            aborted.push(message.id);
            resolve();
          });
        });

      return Response.json({ jsonrpc: "2.0", id: message.id, result: { echo: message.method } });
    },
  });

  stops.push(() => server.stop(true));

  return { origin: `http://127.0.0.1:${server.port}`, aborted, seen };
};

/** A JSON-RPC message the test writes to the bridge. */
interface Sent {
  readonly jsonrpc: "2.0";
  readonly id?: number;
  readonly method: string;
  readonly params?: { readonly requestId: number };
}

/** Stdin as the test feeds it, and every line the bridge wrote. */
const pipes = () => {
  const written: Array<unknown> = [];
  const errors: Array<string> = [];
  const waiters: Array<() => void> = [];
  const queue: Array<string | null> = [];

  const wake = () => {
    for (const waiter of waiters.splice(0)) waiter();
  };

  async function* lines() {
    for (;;) {
      const next = queue.shift();

      if (next === null) return;

      if (next === undefined) await new Promise<void>((resolve) => waiters.push(resolve));
      else yield next;
    }
  }

  const io: BridgeIO = {
    lines: lines(),
    write: (line) => {
      written.push(JSON.parse(line));
      wake();
    },
    err: (text) => void errors.push(text),
  };

  const until = async (done: () => boolean) => {
    while (!done()) await new Promise<void>((resolve) => waiters.push(resolve));
  };

  return {
    io,
    written,
    errors,
    send: (message: Sent | null) => {
      queue.push(message === null ? null : JSON.stringify(message));
      wake();
    },
    wrote: (count: number) => until(() => written.length >= count),
  };
};

const targetFile = (url: string) => {
  const file = join(tempDir("polaris-bridge-"), "target.json");
  writeFileSync(file, JSON.stringify({ url }));

  return file;
};

test("requests reach the server the file names and their answers come back; notifications get none", async () => {
  const mcp = endpoint();
  const { io, written, send, wrote } = pipes();
  const exit = runMcpBridge([targetFile(`${mcp.origin}/mcp/secret-token`)], io);

  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  await wrote(1);
  send(null);

  expect(await exit).toBe(0);
  expect(written).toEqual([{ jsonrpc: "2.0", id: 1, result: { echo: "tools/list" } }]);
  expect(mcp.seen).toEqual(["notifications/initialized", "tools/list"]);
});

test("a cancellation aborts the request in flight, which gets no answer, while others still do", async () => {
  const mcp = endpoint();
  const { io, written, send, wrote } = pipes();
  const exit = runMcpBridge([targetFile(`${mcp.origin}/mcp/secret-token`)], io);

  send({ jsonrpc: "2.0", id: 7, method: "slow" });
  send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 7 } });
  send({ jsonrpc: "2.0", id: 8, method: "ping" });
  await wrote(1);

  // The server hears the abort on its own schedule.
  for (let i = 0; i < 400 && mcp.aborted.length === 0; i++) await Bun.sleep(5);
  send(null);

  expect(await exit).toBe(0);
  expect(mcp.aborted).toEqual([7]);
  expect(written).toEqual([{ jsonrpc: "2.0", id: 8, result: { echo: "ping" } }]);
});

test("a revoked token and an unreachable Daemon answer the request with an error the agent can read", async () => {
  const mcp = endpoint();
  const revoked = pipes();
  const revokedExit = runMcpBridge([targetFile(`${mcp.origin}/mcp/other`)], revoked.io);

  revoked.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  await revoked.wrote(1);
  revoked.send(null);
  await revokedExit;

  expect(revoked.written).toEqual([
    {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "This session's Polaris tools are no longer available" },
    },
  ]);

  const gone = pipes();
  const goneExit = runMcpBridge([targetFile("http://127.0.0.1:1/mcp/secret-token")], gone.io);

  gone.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  await gone.wrote(1);
  gone.send(null);
  await goneExit;

  expect(gone.written).toEqual([
    {
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32000, message: "The Polaris Daemon isn't reachable on this host" },
    },
  ]);
});

test("a file that names no loopback server is refused before anything is relayed", async () => {
  const elsewhere = pipes();

  expect(await runMcpBridge([targetFile("https://example.com/mcp/x")], elsewhere.io)).toBe(1);
  expect(elsewhere.errors[0]).toContain("names no Polaris MCP server");

  const missing = pipes();

  expect(await runMcpBridge([join(tempDir("polaris-bridge-"), "none.json")], missing.io)).toBe(1);
  expect(await runMcpBridge([], pipes().io)).toBe(2);
});
