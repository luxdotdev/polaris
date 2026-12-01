/**
 * `polaris mcp-bridge <file>`: a stdio MCP server that relays each JSON-RPC line to one of the
 * Daemon's loopback MCP servers. `<file>` is a user-only file holding the session's URL, whose
 * path carries its token, so no token is on argv or in an env var (`harness/acp/README.md`).
 */
import { readFile } from "node:fs/promises";
import { readLines } from "../lines.ts";

export interface BridgeIO {
  readonly lines: AsyncIterable<string>;
  readonly write: (line: string) => void;
  readonly err: (text: string) => void;
}

type RpcId = string | number;

/** The fields of a JSON-RPC message the bridge reads; the line itself is relayed untouched. */
interface Message {
  readonly id: RpcId | null;
  readonly method: string | null;
  readonly cancels: RpcId | null;
}

/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns, anti-slop/no-unsafe-dictionary-type -- Effect Schema would cost each bridge process 7 MB (acp/README.md, Cost) */
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const idOf = (value: unknown): RpcId | null =>
  typeof value === "string" || typeof value === "number" ? value : null;

const decodeMessage = (line: string): Message | null => {
  const value = parse(line);

  if (!isRecord(value)) return null;
  const method = typeof value.method === "string" ? value.method : null;

  return {
    id: idOf(value.id),
    method,
    cancels:
      method === "notifications/cancelled" && isRecord(value.params)
        ? idOf(value.params.requestId)
        : null,
  };
};

/** The URL in the session's file, or null when the file is missing or malformed. */
const decodeTarget = (text: string): string | null => {
  const value = parse(text);

  return isRecord(value) && typeof value.url === "string" ? value.url : null;
};

/** A server's answer as one line, whatever whitespace its JSON had; null when it isn't JSON. */
const oneLine = (body: string): string | null => {
  const value = parse(body);

  return value === undefined ? null : JSON.stringify(value);
};
/* oxlint-enable */

/** A JSON-RPC server error, in the range MCP leaves to implementations. */
const SERVER_ERROR = -32000;

/** Only the Daemon's own listeners: a file can't point the bridge anywhere else. */
const loopbackUrl = (raw: string): string | null => {
  const url = URL.canParse(raw) ? new URL(raw) : null;

  return url !== null && url.protocol === "http:" && url.hostname === "127.0.0.1" ? raw : null;
};

const readTarget = async (file: string): Promise<string | null> => {
  const url = decodeTarget(await readFile(file, "utf8").catch(() => ""));

  return url === null ? null : loopbackUrl(url);
};

/** Why a request got no answer from the Daemon, as the agent reads it. */
const refusal = (status: number) =>
  status === 401
    ? "This session's Polaris tools are no longer available"
    : `The Polaris Daemon answered HTTP ${status}`;

const relay = (url: string, io: BridgeIO) => {
  const inFlight = new Map<string, AbortController>();
  const key = (id: RpcId) => JSON.stringify(id);

  const fail = (id: RpcId, message: string) =>
    io.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: SERVER_ERROR, message } }));

  const post = async (line: string, id: RpcId | null, signal: AbortSignal) => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: line,
      signal,
      // A tool call may wait on the user for up to an hour (a Secret Request).
      timeout: false,
    });

    const body = await response.text();

    if (!response.ok) return id === null ? undefined : fail(id, refusal(response.status));
    const answer = body === "" ? null : oneLine(body);

    if (answer !== null) io.write(answer);
  };

  const forward = async (line: string) => {
    const message = decodeMessage(line);

    if (message === null)
      return io.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        })
      );
    // A line without a method is the agent's own answer: nothing is owed for it.
    const id = message.method === null ? null : message.id;
    const controller = new AbortController();

    if (id !== null) inFlight.set(key(id), controller);

    try {
      await post(line, id, controller.signal);
    } catch {
      // A cancelled request gets no response (MCP); anything else means the Daemon is gone.
      if (id !== null && !controller.signal.aborted)
        fail(id, "The Polaris Daemon isn't reachable on this host");
    } finally {
      if (id !== null && inFlight.get(key(id)) === controller) inFlight.delete(key(id));
    }

    // Forwarded first, so a server that cancels by notification hears it; then the request ends.
    if (message.cancels !== null) inFlight.get(key(message.cancels))?.abort();
  };

  return {
    forward,
    stop: () => {
      for (const controller of inFlight.values()) controller.abort();
    },
  };
};

const stdio = (): BridgeIO => ({
  lines: readLines(Bun.stdin.stream()),
  write: (line) => void process.stdout.write(`${line}\n`),
  err: (text) => console.error(text),
});

/** Relays until stdin ends; requests run side by side, so a cancellation overtakes a slow call. */
export const runMcpBridge = async (
  args: ReadonlyArray<string>,
  io: BridgeIO = stdio()
): Promise<number> => {
  const file = args[0];

  if (file === undefined || args.length !== 1) {
    io.err("usage: polaris mcp-bridge <file>");

    return 2;
  }

  const url = await readTarget(file);

  if (url === null) {
    io.err(`polaris mcp-bridge: ${file} names no Polaris MCP server`);

    return 1;
  }

  const { forward, stop } = relay(url, io);
  const running = new Set<Promise<void>>();

  for await (const raw of io.lines) {
    const line = raw.trim();

    if (line === "") continue;
    const task = forward(line);
    running.add(task);
    void task.finally(() => running.delete(task));
  }

  stop();
  await Promise.allSettled(running);

  return 0;
};
