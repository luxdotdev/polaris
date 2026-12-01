import { afterEach, expect, test } from "bun:test";
import { Effect, Stream } from "effect";
import { clientFor, inLocation } from "./Client.ts";

let server: ReturnType<typeof Bun.serve> | null = null;

afterEach(async () => {
  await server?.stop(true);
  server = null;
});

/** Serves `body` as the `/api/event` stream, enqueued one byte at a time. */
const serveBytewise = (body: string) => {
  const bytes = new TextEncoder().encode(body);

  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 1) controller.enqueue(bytes.subarray(i, i + 1));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } }
      ),
  });

  return clientFor({
    url: `http://127.0.0.1:${server.port}`,
    password: "secret",
    opencodePath: "opencode",
  });
};

test("SSE events split into single bytes keep their framing; other sessions' are dropped unparsed", async () => {
  const client = serveBytewise(
    [
      'data: {"type":"server.connected","data":{}}\r\n\r\n',
      'data: {"type":"a","data":{"sessionID":"ses_1","text":"é😀"}}\r\n\r\n',
      ": a comment\n",
      'data: {"type":"b",\n',
      'data:"data":{"sessionID":"ses_1"}}\n\n',
      'data: {"type":"c","data":{"sessionID":"ses_2"}}\n\n',
      "data: not json ses_1\n\n",
      "\n",
      'data: {"type":"cut short","data":{"sessionID":"ses_1"}}\n',
    ].join("")
  );

  const events = await Effect.runPromise(
    Stream.runCollect(client.events(new AbortController().signal, (raw) => raw.includes("ses_1")))
  );

  expect(events).toEqual([
    { type: "server.connected", data: {} },
    { type: "a", data: { sessionID: "ses_1", text: "é😀" } },
    { type: "b", data: { sessionID: "ses_1" } },
  ]);
});

test("a path is scoped to a directory by its location query", () => {
  expect(inLocation("/api/model", "/my repo")).toBe(
    "/api/model?location%5Bdirectory%5D=%2Fmy+repo"
  );
  expect(inLocation("/api/x?name=polaris", "/r")).toBe(
    "/api/x?name=polaris&location%5Bdirectory%5D=%2Fr"
  );
});
