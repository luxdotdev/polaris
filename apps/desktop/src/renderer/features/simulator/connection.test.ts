/** One Simulator's live stream and input through the real connection, over fakes (14-10). */
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { connectSimulator, type SimulatorConnection, type SimulatorStatus } from "./connection.ts";
import {
  AVCC,
  barrierId,
  fakeCanvas,
  type FakeClock,
  fakeClock,
  type FakeTransport,
  fakeTransport,
  installVideoDecoder,
  IOS_SAYS,
  pushVideo,
} from "./connection.testing.ts";
import { ANDROID_SILENCE_MS, LIVENESS } from "./liveness.ts";
import { RETRY_MS } from "./stream.ts";

let codecs: ReturnType<typeof installVideoDecoder>;

let connection: SimulatorConnection | null = null;

beforeEach(() => {
  jest.useFakeTimers();
  codecs = installVideoDecoder();
});

afterEach(() => {
  connection?.dispose();
  connection = null;
  codecs.restore();
  jest.useRealTimers();
});

const connectIos = (transport: FakeTransport) => {
  const statuses: Array<SimulatorStatus> = [];

  connection = connectSimulator({
    transport,
    target: { port: 1, token: "t", id: "iphone", platform: "ios" },
    canvas: fakeCanvas(),
    status: (status) => statuses.push(status),
  });

  return statuses;
};

test("a decoder failure and a broken stream in one batch spend one retry and open one stream (14-10)", () => {
  const transport = fakeTransport(false);
  const statuses = connectIos(transport);

  pushVideo(transport.videos[0], [AVCC.unreadable, AVCC.invalid]);
  jest.advanceTimersByTime(20_000);

  expect(transport.openVideos()).toHaveLength(1);
  expect(transport.openSockets()).toHaveLength(1);
  // The one drop waited 500 ms and opened once: no second retry was ever spent.
  expect(transport.videos).toHaveLength(2);
  expect(statuses.at(-1)?.phase).toBe("reconnecting");
});

test("input reads as stalled only while live: a config before the first frame says nothing (14-10)", () => {
  const transport = fakeTransport(false);
  const statuses = connectIos(transport);
  const socket = transport.sockets[0]!;

  socket.sink.open();
  socket.sink.message(IOS_SAYS.admitted);
  socket.sink.message(IOS_SAYS.config(true));

  expect(statuses.filter((s) => s.stalled && s.phase !== "live")).toEqual([]);

  pushVideo(transport.videos[0], [AVCC.keyframe]);
  jest.advanceTimersByTime(500);

  expect(statuses.at(-1)).toMatchObject({ phase: "live", stalled: true });
});

const IPHONE = { port: 1, token: "t", id: "iphone", platform: "ios" } as const;

const PIXEL = { port: 1, token: "t", id: "pixel", platform: "android" } as const;

/** Runs every microtask queued so far (the decoder reports a missing WebCodecs in one). */
const microtasks = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

const connectOn = (
  transport: FakeTransport,
  target: typeof IPHONE | typeof PIXEL,
  options: { readonly clock: FakeClock; readonly preferMjpeg?: boolean }
) => {
  const statuses: Array<SimulatorStatus> = [];

  connection = connectSimulator({
    transport,
    target,
    canvas: fakeCanvas(),
    status: (status) => statuses.push(status),
    ...options,
  });

  return statuses;
};

/** An iOS open made live: socket open, input admitted, its config read and one frame painted. */
const liveIos = (transport: FakeTransport, orientation = "portrait") => {
  const socket = transport.sockets.at(-1)!;

  socket.sink.open();
  socket.sink.message(IOS_SAYS.admitted);
  socket.sink.message(IOS_SAYS.config(false, orientation));
  pushVideo(transport.videos.at(-1), [AVCC.keyframe]);

  return socket;
};

/** Opens a second generation after the first drops: the first's socket is now stale. */
const secondOpen = (transport: FakeTransport, clock: FakeClock) => {
  const stale = liveIos(transport);

  stale.sink.closed(1013, "");
  clock.advance(RETRY_MS[0]);
  liveIos(transport);

  return stale;
};

test("a stale socket's config changes neither the orientation nor anything reported (14-10)", () => {
  const transport = fakeTransport(false);
  const clock = fakeClock();
  const statuses = connectOn(transport, IPHONE, { clock });
  const stale = secondOpen(transport, clock);
  const reported = statuses.length;

  stale.sink.message(IOS_SAYS.config(true, "landscape_left"));

  expect(statuses).toHaveLength(reported);
  expect(statuses.at(-1)).toMatchObject({ phase: "live", orientation: "portrait", stalled: false });
});

test("a stale socket's failed barrier doesn't stall the current open (14-10)", () => {
  const transport = fakeTransport(false);
  const clock = fakeClock();
  const statuses = connectOn(transport, IPHONE, { clock });
  const stale = secondOpen(transport, clock);

  // Each open's watch numbers its barriers from 1: the stale answer names the live one's id.
  stale.sink.message(IOS_SAYS.barrier(1, false));
  clock.advance(500);

  expect(statuses.at(-1)).toMatchObject({ phase: "live", stalled: false });
});

test("a failed barrier stalls live input, and a later good answer clears it (14-10)", () => {
  const transport = fakeTransport(false);
  const clock = fakeClock();
  const statuses = connectOn(transport, IPHONE, { clock });
  const socket = liveIos(transport);

  const answerLast = (ok: boolean) =>
    socket.sink.message(
      IOS_SAYS.barrier(
        socket.sent.map(barrierId).findLast((id) => id !== null)!,
        ok
      )
    );

  answerLast(false);
  expect(statuses.at(-1)).toMatchObject({ phase: "live", stalled: true });

  // The heartbeat sends the next barrier once none is outstanding.
  clock.advance(LIVENESS.heartbeatMs);
  answerLast(true);

  expect(statuses.at(-1)).toMatchObject({ phase: "live", stalled: false });
});

test("input sent before the hub admits it goes out on admission, in order, before the first barrier (14-10)", () => {
  const transport = fakeTransport(false);
  const clock = fakeClock();

  connectOn(transport, IPHONE, { clock });
  connection?.button("home");
  connection?.button("lock");

  const socket = transport.sockets[0]!;

  socket.sink.open();
  expect(socket.sent).toEqual([]);
  socket.sink.message(IOS_SAYS.admitted);

  expect(socket.sent.map(barrierId)).toEqual([null, null, 1]);
});

test("a stale decoder that finds no WebCodecs changes nothing on the current open (14-10)", async () => {
  codecs.restore();
  const transport = fakeTransport(true);
  const clock = fakeClock();
  const statuses = connectOn(transport, IPHONE, { clock });

  codecs = installVideoDecoder();
  connection?.reconnect();
  await microtasks();

  expect(transport.videos.map((v) => v.format)).toEqual(["avcc", "avcc"]);
  expect(transport.openVideos()).toHaveLength(1);
  expect(clock.pending()).toBe(0);
  expect(statuses.at(-1)).toMatchObject({ phase: "connecting", format: "avcc" });
});

test("a stale Android decoder that finds no WebCodecs changes nothing on the current open (14-10)", async () => {
  codecs.restore();
  const transport = fakeTransport(false);
  const clock = fakeClock();
  const statuses = connectOn(transport, PIXEL, { clock });

  codecs = installVideoDecoder();
  connection?.reconnect();
  await microtasks();

  expect(transport.openSockets()).toHaveLength(1);
  expect(clock.pending()).toBe(0);
  expect(statuses.at(-1)).toMatchObject({ phase: "connecting", detail: null });
});

test("a stale MJPEG feed's end changes nothing on the current open (14-10)", () => {
  const transport = fakeTransport(true);
  const clock = fakeClock();
  const statuses = connectOn(transport, IPHONE, { clock, preferMjpeg: true });

  connection?.reconnect();
  transport.videos[0]!.sink.end(null);

  expect(transport.videos.map((v) => v.format)).toEqual(["mjpeg", "mjpeg"]);
  expect(clock.pending()).toBe(0);
  expect(statuses.at(-1)).toMatchObject({ phase: "connecting", detail: null });
});

test("with no WebCodecs a local iOS stream falls back to MJPEG, and a remote one drops (14-10)", async () => {
  codecs.restore();

  const local = fakeTransport(true);
  const localStatuses = connectOn(local, IPHONE, { clock: fakeClock() });

  await microtasks();
  expect(local.videos.map((v) => v.format)).toEqual(["avcc", "mjpeg"]);
  expect(local.openVideos().map((v) => v.format)).toEqual(["mjpeg"]);
  expect(localStatuses.at(-1)).toMatchObject({ phase: "connecting", format: "mjpeg" });
  connection?.dispose();

  const remote = fakeTransport(false);
  const clock = fakeClock();
  const remoteStatuses = connectOn(remote, IPHONE, { clock });

  await microtasks();
  expect(remote.openVideos()).toEqual([]);
  expect(clock.pending()).toBe(1);
  expect(remoteStatuses.at(-1)).toMatchObject({ phase: "reconnecting", format: "avcc" });
});

test("a connection disposed before its decoder finds no WebCodecs reports nothing after (14-10)", async () => {
  codecs.restore();
  const transport = fakeTransport(true);
  const statuses = connectOn(transport, IPHONE, { clock: fakeClock() });

  connection?.dispose();
  const reported = statuses.length;

  await microtasks();

  expect(statuses).toHaveLength(reported);
  expect(transport.videos).toHaveLength(1);
});

test("Android input stalls after five silent seconds and recovers with the next frame (14-10)", () => {
  const transport = fakeTransport(false);
  const clock = fakeClock();
  const statuses = connectOn(transport, PIXEL, { clock });
  const socket = transport.sockets[0]!;
  const frame = { kind: "binary", data: new Uint8Array([0, 0, 0, 1, 9]) } as const;

  socket.sink.open();
  socket.sink.message(frame);
  clock.advance(ANDROID_SILENCE_MS - 500);
  expect(statuses.at(-1)).toMatchObject({ phase: "live", stalled: false });

  clock.advance(500);
  expect(statuses.at(-1)).toMatchObject({ phase: "live", stalled: true });

  socket.sink.message(frame);
  clock.advance(500);
  expect(statuses.at(-1)).toMatchObject({ phase: "live", stalled: false });
});

test("reconnect opens a fresh stream from live as from failed (14-10)", () => {
  const transport = fakeTransport(false);
  const clock = fakeClock();
  const statuses = connectOn(transport, IPHONE, { clock });

  liveIos(transport);
  connection?.reconnect();

  expect(transport.videos).toHaveLength(2);
  expect(transport.openVideos()).toEqual(transport.videos.slice(1));
  expect(statuses.at(-1)?.phase).toBe("connecting");

  for (const wait of RETRY_MS) {
    transport.sockets.at(-1)!.sink.closed(1013, "");
    clock.advance(wait);
  }

  transport.sockets.at(-1)!.sink.closed(1013, "");
  expect(statuses.at(-1)?.phase).toBe("failed");
  const spent = transport.videos.length;

  connection?.reconnect();

  expect(transport.openVideos()).toEqual(transport.videos.slice(spent));
  expect(transport.openVideos()).toHaveLength(1);
  expect(statuses.at(-1)?.phase).toBe("connecting");
});

test("dispose stops the liveness tick and every timer the connection set (14-10)", () => {
  const transport = fakeTransport(false);
  const clock = fakeClock();

  connectOn(transport, IPHONE, { clock });
  liveIos(transport).sink.closed(1013, "");
  clock.advance(1000);
  transport.sockets.at(-1)!.sink.closed(1013, "");
  expect(clock.live()).toBeGreaterThan(0);

  connection?.dispose();

  expect(clock.live()).toBe(0);
});
