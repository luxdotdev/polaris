/** One Simulator's live stream and input through the real connection, over fakes (14-10). */
import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { connectSimulator, type SimulatorConnection, type SimulatorStatus } from "./connection.ts";
import {
  AVCC,
  fakeCanvas,
  type FakeTransport,
  fakeTransport,
  installVideoDecoder,
  IOS_SAYS,
  pushVideo,
} from "./connection.testing.ts";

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
