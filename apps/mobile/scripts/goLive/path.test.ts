import { afterEach, expect, test } from "bun:test";
import { connect, createServer } from "node:net";
import { Predicate } from "effect";
import { type NetworkPath, openPath } from "./path.ts";

const stops: Array<() => void> = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

/** A relay that answers every message with itself, behind a path. */
const echoBehind = async (roundTrip: number, answer = true): Promise<NetworkPath> => {
  const echo = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (request, server) =>
      server.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: { message: (socket, message) => void (answer && socket.send(message)) },
  });

  const path = await openPath(`ws://127.0.0.1:${echo.port}/v1`, roundTrip);

  stops.push(path.stop, () => void echo.stop(true));

  return path;
};

const dial = (path: NetworkPath) => {
  const socket = new WebSocket(path.url);
  const heard: Array<string> = [];

  socket.addEventListener("message", ({ data }) => heard.push(String(data)));

  return {
    socket,
    heard,
    opened: new Promise<boolean>((resolve) => {
      socket.addEventListener("open", () => resolve(true));
      socket.addEventListener("close", () => resolve(false));
    }),
  };
};

const until = async (done: () => boolean) => {
  while (!done()) await Bun.sleep(1);
};

test("a black hole swallows an open connection's messages without closing it; a new dial works", async () => {
  const path = await echoBehind(0);
  const old = dial(path);
  expect(await old.opened).toBe(true);

  path.blackHole();
  old.socket.send("lost");
  const fresh = dial(path);
  expect(await fresh.opened).toBe(true);
  fresh.socket.send("heard");
  await until(() => fresh.heard.length === 1);

  expect(old.heard).toEqual([]);
  expect(old.socket.readyState).toBe(WebSocket.OPEN);
});

test("down closes what is open and refuses dials until up", async () => {
  const path = await echoBehind(0);
  const old = dial(path);
  await old.opened;

  path.down();
  await until(() => old.socket.readyState === WebSocket.CLOSED);
  expect(await dial(path).opened).toBe(false);

  path.up();
  expect(await dial(path).opened).toBe(true);
});

test("a path with a message on its way isn't quiet, and becomes so once it was answered", async () => {
  const path = await echoBehind(60);
  const { socket, heard, opened } = dial(path);
  await opened;
  await until(() => path.quiet(0, 40));

  socket.send("hello");
  await until(() => !path.quiet(0, 40));
  await until(() => path.quiet(0, 40));

  expect(heard).toEqual(["hello"]);
});

test("bytes sent within one millisecond arrive in the order they were sent", async () => {
  const count = 20_000;
  const numbered = Array.from({ length: count }, (_, n) => String(n).padStart(6, "0"));

  // Each number is a write of its own, as fast as the event loop turns.
  const sender = createServer((socket) => {
    const waiting = [...numbered];

    const next = () => {
      const text = waiting.shift();

      if (text === undefined) return;
      socket.write(text);
      setImmediate(next);
    };

    next();
  });

  await new Promise<void>((resolve) => sender.listen(0, "127.0.0.1", resolve));
  const bound = sender.address();

  if (bound === null || Predicate.isString(bound)) throw new Error("the sender has no port");
  const path = await openPath(`ws://127.0.0.1:${bound.port}/v1`, 60);
  const phone = connect(Number(new URL(path.url).port), "127.0.0.1");
  let heard = "";

  stops.push(
    path.stop,
    () => void sender.close(),
    () => void phone.destroy()
  );
  phone.on("data", (bytes) => {
    heard += bytes.toString();
  });
  await until(() => heard.length >= count * 6);

  expect(heard === numbered.join("")).toBe(true);
});

test("the relay's own answer doesn't end the wait for the Host's", async () => {
  const path = await echoBehind(0);
  const { socket, heard, opened } = dial(path);
  await opened;

  socket.send("the relay answers this at once");
  await until(() => heard.length === 1);
  await until(() => path.quiet(0, 40));

  expect(path.quiet(0, 60_000)).toBe(false);
});
