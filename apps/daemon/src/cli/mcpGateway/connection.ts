/**
 * A JSON-RPC client for one backend: HTTP posts to a Daemon URL, or lines to a stdio server the
 * gateway starts. Both forward a cancellation to the backend before the request ends.
 */
import { readLines } from "../../lines.ts";
import { childEnv } from "../../service/childEnv.ts";
import {
  idOf,
  isObject,
  numberOf,
  type Json,
  type JsonObject,
  parseJson,
  refusal,
  type RpcId,
  stringOf,
  UNREACHABLE,
} from "../mcpWire.ts";
import type { BackendSpec, HttpBackend, StdioBackend } from "./file.ts";

export interface Connection {
  /** The result, or a rejection whose message the agent reads; an aborted request rejects too. */
  readonly request: (method: string, params: JsonObject, signal?: AbortSignal) => Promise<Json>;
  readonly notify: (method: string, params?: JsonObject) => void;
  readonly close: () => void;
}

/** Starts a connection; stdio reports server exits and catalog changes. */
export type Connect = (
  spec: BackendSpec,
  onExit: (reason: string) => void,
  onToolsChanged: () => void
) => Connection;

export class CallError extends Error {}

const aborted = () => new CallError("Cancelled");

/** A JSON-RPC response's result, or a CallError with its error's message. */
const settle = (message: JsonObject): Json => {
  if (!isObject(message.error)) return message.result ?? null;

  throw new CallError(stringOf(message.error.message) ?? "The server answered with an error");
};

const cancelled = (requestId: number): JsonObject => ({ requestId, reason: "Cancelled" });

const CANCEL_GRACE_MS = 250;

const httpConnection = (spec: HttpBackend): Connection => {
  let next = 0;

  const post = (body: JsonObject, signal?: AbortSignal) =>
    fetch(spec.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...body }),
      signal: signal ?? null,
      // A tool call may wait on the user for up to an hour (a Secret Request).
      timeout: false,
    });

  const notify = (method: string, params?: JsonObject) =>
    void post(params === undefined ? { method } : { method, params }).catch(() => {});

  const send = async (id: number, method: string, params: JsonObject, signal: AbortSignal) => {
    const response = await post({ id, method, params }, signal).catch(() => {
      throw signal.aborted ? aborted() : new CallError(UNREACHABLE);
    });

    const body = await response.text().catch(() => "");

    if (signal.aborted) throw aborted();

    if (!response.ok) throw new CallError(refusal(response.status));
    const message = parseJson(body);

    if (!isObject(message)) throw new CallError(`${spec.name} answered something other than JSON`);

    return settle(message);
  };

  const request = async (method: string, params: JsonObject, signal?: AbortSignal) => {
    const id = ++next;
    const inner = new AbortController();

    // Give the server a short chance to process the notification before cutting off the request.
    const onAbort = () =>
      void post(
        { method: "notifications/cancelled", params: cancelled(id) },
        AbortSignal.timeout(CANCEL_GRACE_MS)
      )
        .then((response) => void response.body?.cancel().catch(() => {}))
        .catch(() => {})
        .finally(() => inner.abort());

    if (signal?.aborted === true) throw aborted();
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      const result = await send(id, method, params, inner.signal);

      if (signal?.aborted) throw aborted();

      return result;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  };

  return { request, notify, close: () => {} };
};

interface Pending {
  readonly resolve: (result: Json) => void;
  readonly reject: (error: Error) => void;
}

/** Answers a request the server sends: the gateway offers no client capabilities. */
const refuseRequest = (write: (message: JsonObject) => void, id: RpcId) =>
  write({ id, error: { code: -32601, message: "The Polaris gateway doesn't handle this" } });

export const stdioConnection = (
  spec: StdioBackend,
  onExit: (reason: string) => void,
  onToolsChanged: () => void,
  env: NodeJS.ProcessEnv = { ...process.env, ...spec.env }
): Connection => {
  const child = Bun.spawn([spec.command, ...spec.args], {
    env: childEnv(env),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  });

  const pending = new Map<number, Pending>();
  let next = 0;
  let stopped: string | null = null;

  const write = (message: JsonObject) => {
    if (stopped !== null) return;
    void child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    void child.stdin.flush();
  };

  const receive = (line: string) => {
    const message = parseJson(line);

    if (!isObject(message)) return;

    const method = stringOf(message.method);

    if (method !== null) {
      const id = idOf(message.id);

      if (id !== null) return refuseRequest(write, id);

      if (method === "notifications/tools/list_changed") onToolsChanged();

      return;
    }

    const id = numberOf(message.id);
    const waiter = id === null ? undefined : pending.get(id);

    if (waiter === undefined || id === null) return;
    pending.delete(id);

    try {
      waiter.resolve(settle(message));
    } catch (error) {
      waiter.reject(error instanceof Error ? error : new CallError(String(error)));
    }
  };

  void (async () => {
    for await (const line of readLines(child.stdout)) receive(line);
  })().catch(() => {});

  void child.exited.then((code) => {
    stopped = `${spec.name} stopped (exit ${code})`;

    for (const waiter of pending.values()) waiter.reject(new CallError(stopped));
    pending.clear();
    onExit(stopped);
  });

  const request = (method: string, params: JsonObject, signal?: AbortSignal) =>
    new Promise<Json>((resolve, reject) => {
      if (stopped !== null) return reject(new CallError(stopped));

      if (signal?.aborted === true) return reject(aborted());
      const id = ++next;

      const onAbort = () => {
        write({ method: "notifications/cancelled", params: cancelled(id) });
        pending.delete(id);
        reject(aborted());
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      const done = () => signal?.removeEventListener("abort", onAbort);
      pending.set(id, {
        resolve: (result) => (done(), resolve(result)),
        reject: (error) => (done(), reject(error)),
      });
      write({ id, method, params });
    });

  return {
    request,
    notify: (method, params) => write(params === undefined ? { method } : { method, params }),
    close: () => {
      void child.stdin.end();
      child.kill();
    },
  };
};

/** A spawn that fails (a missing binary) throws here; the backend reports it as its reason. */
export const connect: Connect = (spec, onExit, onToolsChanged) =>
  "url" in spec ? httpConnection(spec) : stdioConnection(spec, onExit, onToolsChanged);
