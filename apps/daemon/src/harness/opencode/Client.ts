/**
 * HTTP and SSE to one `opencode serve` over OpenCode 2's `/api`, with basic auth on every
 * request. A request names its directory itself (`inLocation`), and `/api/event` carries
 * every directory's events, so a session reads only the ones that name it.
 */
import { Effect, Stream } from "effect";
import { HarnessError, unsubmitted } from "../HarnessDriver.ts";
import { readLines } from "../../lines.ts";
import type * as P from "./protocol.ts";
import { opencodeError, type ServerHandle } from "./Server.ts";

export interface OpenCodeClient {
  /** The parsed JSON response, or null for an empty one (204). */
  readonly get: (path: string) => Effect.Effect<P.Payload, HarnessError>;
  readonly send: (
    method: "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body?: P.Outgoing
  ) => Effect.Effect<P.Payload, HarnessError>;
  /**
   * The server's `/api/event` stream: each `data:` payload `concerns` accepts, parsed. Ends when
   * the server closes it; aborting `signal` ends it too (interruption alone waits for the next event).
   */
  readonly events: (
    signal: AbortSignal,
    concerns: (raw: string) => boolean
  ) => Stream.Stream<P.Payload, HarnessError>;
  /** A WebSocket to `path` on the server, authenticated by header: nothing secret in the URL. */
  readonly socket: (path: string) => WebSocket;
}

/** `path` scoped to a directory, the way `/api` routes take a location. */
export const inLocation = (path: string, directory: string) =>
  `${path}${path.includes("?") ? "&" : "?"}${new URLSearchParams({ "location[directory]": directory }).toString()}`;

export const authorization = (handle: ServerHandle) => ({
  authorization: `Basic ${btoa(`opencode:${handle.password}`)}`,
});

/** The stream's first event; it names no session and tells a subscriber it is connected. */
const CONNECTED = '"server.connected"';

/** Splits an SSE body into the JSON of each event's `data:` lines that `concerns` accepts. */
async function* sseData(
  body: ReadableStream<Uint8Array>,
  concerns: (raw: string) => boolean
): AsyncGenerator<P.Payload> {
  let data: Array<string> = [];

  for await (const raw of readLines(body)) {
    const line = raw.replace(/\r$/, "");

    if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    else if (line === "" && data.length > 0) {
      const payload = data.join("\n");
      data = [];

      // Other sessions' events are dropped unparsed: one stream carries the whole server's.
      if (!payload.includes(CONNECTED) && !concerns(payload)) continue;

      try {
        const parsed: P.Payload = JSON.parse(payload);
        yield parsed;
      } catch {
        // A malformed event is skipped, like an unknown one.
      }
    }
  }
}

// These responses reject the request itself; a timeout or server failure may follow acceptance.
const rejected = new Set([401, 405, 413, 415]);

export const clientFor = (handle: ServerHandle): OpenCodeClient => {
  const headers = authorization(handle);

  const request = (method: string, path: string, init: RequestInit) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(`${handle.url}${path}`, { ...init, method, signal });

        const text = await response.text();

        if (!response.ok) {
          const error = opencodeError(
            `${method} ${path} → ${response.status}${text ? `: ${text.slice(0, 500)}` : ""}`
          );

          throw rejected.has(response.status) ? unsubmitted(error) : error;
        }

        const parsed: P.Payload = text === "" ? null : JSON.parse(text);

        return parsed;
      },
      catch: (cause) =>
        cause instanceof HarnessError
          ? cause
          : opencodeError(
              cause instanceof Error ? cause.message : `${method} ${path} failed`,
              cause
            ),
    });

  const events: OpenCodeClient["events"] = (signal, concerns) =>
    Stream.unwrap(
      Effect.tryPromise({
        try: async () => {
          const response = await fetch(`${handle.url}/api/event`, {
            headers: { ...headers, accept: "text/event-stream" },
            signal,
          });

          if (!response.ok || response.body === null)
            throw new Error(`GET /api/event → ${response.status}`);

          return response.body;
        },
        catch: (cause) => opencodeError("couldn't subscribe to OpenCode's events", cause),
      }).pipe(
        Effect.map((body) =>
          Stream.fromAsyncIterable(sseData(body, concerns), (cause) =>
            opencodeError("OpenCode's event stream failed", cause)
          )
        )
      )
    );

  return {
    get: (path) => request("GET", path, { headers }),
    send: (method, path, body) =>
      request(
        method,
        path,
        body === undefined
          ? { headers }
          : {
              headers: { ...headers, "content-type": "application/json" },
              body: JSON.stringify(body),
            }
      ),
    events,
    // Bun's WebSocket takes headers; the DOM type doesn't know the option.
    socket: (path) => new WebSocket(`${handle.url.replace(/^http/, "ws")}${path}`, { headers }),
  };
};
