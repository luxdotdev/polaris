/**
 * Fakes at the connection's boundary (14-10): a transport that records every video feed and
 * input socket it opened, a WebCodecs stand-in, and a canvas the painter can hold.
 */
import { Option, Schema } from "effect";
import type { IpcError } from "../../../shared/api.ts";
import type { SimulatorSocketMessage } from "../../../shared/simulatorContract.ts";
import { AVCC_TAG } from "./avcc.ts";
import type { Clock } from "./connection.ts";
import { IOS_TAG } from "./protocol.ts";
import type { SimulatorTransport, SocketSink, VideoSink } from "./transport.ts";
import type { CanvasSurface } from "./video.ts";

export interface FakeVideo {
  readonly format: string;
  readonly sink: VideoSink;
  stopped: boolean;
}

export interface FakeSocket {
  readonly sink: SocketSink;
  readonly sent: Array<SimulatorSocketMessage>;
  closed: boolean;
}

export interface FakeTransport extends SimulatorTransport {
  readonly videos: Array<FakeVideo>;
  readonly sockets: Array<FakeSocket>;
  /** Feeds and sockets opened and not yet stopped or closed by the connection. */
  readonly openVideos: () => ReadonlyArray<FakeVideo>;
  readonly openSockets: () => ReadonlyArray<FakeSocket>;
}

/** As the bridge: nothing reaches a sink after the connection stopped or closed it. */
export const fakeTransport = (local: boolean): FakeTransport => {
  const videos: Array<FakeVideo> = [];
  const sockets: Array<FakeSocket> = [];

  return {
    local,
    videos,
    sockets,
    openVideos: () => videos.filter((v) => !v.stopped),
    openSockets: () => sockets.filter((s) => !s.closed),
    video: (_target, format, sink) => {
      const video: FakeVideo = { format, sink, stopped: false };

      videos.push(video);

      return () => {
        video.stopped = true;
      };
    },
    socket: (_target, sink) => {
      const socket: FakeSocket = { sink, sent: [], closed: false };

      sockets.push(socket);

      return {
        send: (message) => {
          if (!socket.closed) socket.sent.push(message);
        },
        close: () => {
          socket.closed = true;
        },
      };
    },
  };
};

/** Pushes one batch of chunks into a feed, as the bridge does, unless it was stopped. */
export const pushVideo = (video: FakeVideo | undefined, chunks: ReadonlyArray<Uint8Array>) => {
  if (video !== undefined && !video.stopped) video.sink.bytes(chunks);
};

export const endVideo = (video: FakeVideo | undefined, error: IpcError | null) => {
  if (video === undefined || video.stopped) return;
  video.stopped = true;
  video.sink.end(error);
};

/** One `[len][tag][payload]` chunk of `stream.avcc`. */
export const avccChunk = (tag: number, payload: ReadonlyArray<number>) => {
  const out = new Uint8Array(5 + payload.length);

  new DataView(out.buffer).setUint32(0, payload.length + 1);
  out[4] = tag;
  out.set(payload, 5);

  return out;
};

export const AVCC = {
  keyframe: avccChunk(AVCC_TAG.keyframe, [0, 0, 0, 1, 0x65]),
  /** A description the decoder can't read: the decoder reports an error at once. */
  unreadable: avccChunk(AVCC_TAG.description, [0]),
  /** A length of zero: the demuxer calls the stream broken. */
  invalid: new Uint8Array([0, 0, 0, 0, 0]),
};

type Body = Readonly<Record<string, string | number | boolean>>;

const binary = (tag: number, body?: Body): SimulatorSocketMessage => {
  const json =
    body === undefined ? new Uint8Array() : new TextEncoder().encode(JSON.stringify(body));

  const data = new Uint8Array(1 + json.length);

  data[0] = tag;
  data.set(json, 1);

  return { kind: "binary", data };
};

/** What serve-sim's input socket says. */
export const IOS_SAYS = {
  admitted: binary(IOS_TAG.admitted),
  config: (inputUnavailable: boolean, orientation = "portrait") =>
    binary(IOS_TAG.config, { width: 390, height: 844, orientation, inputUnavailable }),
  barrier: (requestId: number, ok: boolean) => binary(IOS_TAG.barrierDone, { requestId, ok }),
};

/** The request id of a barrier the connection sent, or null for any other message. */
const decodeBarrier = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ requestId: Schema.Number }))
);

export const barrierId = (message: SimulatorSocketMessage): number | null => {
  if (message.kind !== "binary" || message.data[0] !== IOS_TAG.barrier) return null;
  const body = decodeBarrier(new TextDecoder().decode(message.data.subarray(1)));

  return Option.getOrNull(Option.map(body, (b) => b.requestId));
};

export interface FakeDecoder {
  readonly error: (message: string) => void;
  /** Hands the painter a decoded frame of this size, as WebCodecs' output does. */
  readonly paint: (width: number, height: number) => void;
  state: string;
}

/** What the painter reads of a decoded frame. */
interface FakeFrame {
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly close: () => void;
}

/** A WebCodecs stand-in: configures, and paints or fails when the test says. */
export const installVideoDecoder = (supported = true) => {
  const decoders: Array<FakeDecoder> = [];

  const NAMES = ["VideoDecoder", "EncodedVideoChunk"] as const;

  const saved = NAMES.map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  );

  class StandIn {
    state = "unconfigured";
    readonly error: (message: string) => void;
    readonly paint: (width: number, height: number) => void;

    constructor(init: { error: (error: Error) => void; output: (frame: FakeFrame) => void }) {
      this.error = (message) => init.error(new Error(message));
      this.paint = (displayWidth, displayHeight) =>
        init.output({ displayWidth, displayHeight, close: () => undefined });
      decoders.push(this);
    }

    static isConfigSupported = () => Promise.resolve({ supported });
    configure() {
      this.state = "configured";
    }
    decode() {}
    close() {
      this.state = "closed";
    }
  }

  // The connection only constructs, configures, decodes and closes one; decode ignores the chunk.
  Reflect.set(globalThis, "VideoDecoder", StandIn);
  Reflect.set(globalThis, "EncodedVideoChunk", class {});

  return {
    decoders,
    restore: () => {
      for (const [name, descriptor] of saved) {
        if (descriptor === undefined) Reflect.deleteProperty(globalThis, name);
        else Object.defineProperty(globalThis, name, descriptor);
      }
    },
  };
};

/** A canvas the painter holds; nothing draws on it. */
export const fakeCanvas = (): CanvasSurface => ({ getContext: () => null, width: 0, height: 0 });

interface Timer {
  at: number;
  readonly every: number | null;
  readonly run: () => void;
  cancelled: boolean;
}

export interface FakeClock extends Clock {
  /** Moves time on, running every timer due on the way in order. */
  readonly advance: (ms: number) => void;
  /** One-shot timers set and not yet run or cancelled (the connection's retries and sends). */
  readonly pending: () => number;
  /** Every timer, one-shot or repeating, not yet run or cancelled. */
  readonly live: () => number;
}

export const fakeClock = (): FakeClock => {
  let now = 0;
  const timers: Array<Timer> = [];

  const add = (ms: number, every: number | null, run: () => void) => {
    const timer: Timer = { at: now + ms, every, run, cancelled: false };

    timers.push(timer);

    return () => {
      timer.cancelled = true;
    };
  };

  const next = (until: number) =>
    timers
      .filter((t) => !t.cancelled && t.at <= until)
      .toSorted((a, b) => a.at - b.at)
      .at(0);

  return {
    now: () => now,
    after: (ms, run) => add(ms, null, run),
    every: (ms, run) => add(ms, ms, run),
    pending: () => timers.filter((t) => !t.cancelled && t.every === null).length,
    live: () => timers.filter((t) => !t.cancelled).length,
    advance: (ms) => {
      const until = now + ms;

      for (let timer = next(until); timer !== undefined; timer = next(until)) {
        now = timer.at;

        // A repeating timer keeps its entry, so the handle `every` returned still cancels it.
        if (timer.every === null) timer.cancelled = true;
        else timer.at += timer.every;
        timer.run();
      }

      now = until;
    },
  };
};
