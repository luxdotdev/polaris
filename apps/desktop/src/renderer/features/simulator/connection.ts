/**
 * One Simulator's live stream and input, outside React: video onto the canvas, input in order
 * once admitted, barriers for liveness, and reconnects. `stream.ts` decides; this runs it.
 */
import { createMachineStore } from "@polaris/view-state";
import type { SimulatorSocketMessage } from "../../../shared/simulatorContract.ts";
import { avccDemuxer } from "./avcc.ts";
import type { Size } from "./geometry.ts";
import { ANDROID_SILENCE_MS, barrierWatch, LIVENESS } from "./liveness.ts";
import { freshFrames, mjpegParser } from "./mjpeg.ts";
import {
  androidInput,
  type HardwareButton,
  iosInput,
  type Orientation,
  readIos,
  rotatedLeft,
} from "./protocol.ts";
import {
  isStreamEmitted,
  phaseOf,
  type StreamEmitted,
  type StreamEvent,
  streamMachine,
  type StreamPhase,
  type StreamSnapshot,
  type VideoFormat,
} from "./stream.ts";
import type { HubTarget, InputSocket, SimulatorTransport } from "./transport.ts";
import {
  annexBDecoder,
  avccDecoder,
  type CanvasSurface,
  canvasPainter,
  type DecoderFailure,
  jpegPainter,
} from "./video.ts";

export type { StreamPhase } from "./stream.ts";

export interface SimulatorStatus {
  readonly phase: StreamPhase;
  /** Input isn't reaching the Simulator (barrier unanswered or failed; Android: no frames). */
  readonly stalled: boolean;
  /** The frame's size in pixels, once one has painted. */
  readonly screen: Size | null;
  readonly format: VideoFormat;
  readonly orientation: Orientation | null;
  /** Why the stream failed or is reconnecting, as the hub or the bridge said it. */
  readonly detail: string | null;
}

/** Input queued before admission past this is dropped: it would land long after it was meant. */
const MAX_QUEUED = 256;

const TICK_MS = 500;

/** Time for the connection; a model test drives its own. */
export interface Clock {
  readonly now: () => number;
  /** Runs `run` once after `ms`; the result cancels it. */
  readonly after: (ms: number, run: () => void) => () => void;
  readonly every: (ms: number, run: () => void) => () => void;
}

const realClock: Clock = {
  now: () => performance.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);

    return () => clearTimeout(timer);
  },
  every: (ms, run) => {
    const timer = setInterval(run, ms);

    return () => clearInterval(timer);
  },
};

export interface ConnectionInput {
  readonly transport: SimulatorTransport;
  readonly target: HubTarget;
  readonly canvas: CanvasSurface;
  readonly status: (status: SimulatorStatus) => void;
  /** Set to skip WebCodecs and use MJPEG (local Hosts only). */
  readonly preferMjpeg?: boolean;
  readonly clock?: Clock;
}

export interface SimulatorConnection {
  readonly send: (
    planned: ReadonlyArray<{ readonly at: number; readonly message: SimulatorSocketMessage }>
  ) => void;
  readonly touch: (type: "begin" | "move" | "end", x: number, y: number, at: number) => void;
  readonly button: (button: HardwareButton) => void;
  readonly rotate: () => void;
  readonly key: (
    type: "down" | "up",
    code: { usage: number | null; key: string; android: number | null }
  ) => void;
  readonly scroll: (scroll: { dx: number; dy: number; x: number; y: number }) => void;
  readonly reconnect: () => void;
  readonly dispose: () => void;
}

const same = (a: SimulatorStatus, b: SimulatorStatus) =>
  a.phase === b.phase &&
  a.stalled === b.stalled &&
  a.format === b.format &&
  a.orientation === b.orientation &&
  a.detail === b.detail &&
  a.screen?.width === b.screen?.width &&
  a.screen?.height === b.screen?.height;

/** Every connection's machine, keyed by connection; a disposed one is forgotten. */
const streams = createMachineStore(streamMachine);

let connections = 0;

/** A connection's snapshot now, outside React (the Tear model reads it). */
export const streamSnapshot = (key: string): StreamSnapshot => streams.get(key);

const formatFor = (ios: boolean, local: boolean, preferMjpeg: boolean): VideoFormat => {
  if (!ios) return "annexb";

  return preferMjpeg && local ? "mjpeg" : "avcc";
};

/** How a decoder failure reads to the machine: only `unsupported` may fall back. */
const decoderEvent = (generation: number) => (failure: DecoderFailure, detail: string) =>
  failure === "unsupported"
    ? ({ type: "unsupported", generation, detail } as const)
    : ({ type: "drop", generation, detail } as const);

export const connectSimulator = (input: ConnectionInput): SimulatorConnection => {
  const { transport, target } = input;
  const clock = input.clock ?? realClock;
  const ios = target.platform === "ios";
  const key = String(++connections);

  let screen: Size | null = null;
  let orientation: Orientation | null = null;
  let reported: SimulatorStatus | null = null;

  const report = () => {
    const snapshot = streams.get(key);

    if (snapshot.value === "idle" || snapshot.value === "disposed") return;
    const { context } = snapshot;

    const next: SimulatorStatus = {
      phase: phaseOf(snapshot.value),
      stalled: context.stalled,
      screen,
      format: context.format,
      orientation,
      detail: context.detail,
    };

    if (reported !== null && same(reported, next)) return;
    reported = next;
    input.status(next);
  };

  const painter = canvasPainter(input.canvas, (size) => {
    screen = size;
    report();
  });

  let cancelRetry = () => {};

  let stopVideo = () => {};

  let socket: InputSocket | null = null;

  let queued: Array<SimulatorSocketMessage> = [];

  let watch = barrierWatch();
  let lastFrameAt = 0;
  let socketOpenedAt = 0;
  let lastSendAt = Promise.resolve();

  const context = () => streams.get(key).context;

  const deliver = (message: SimulatorSocketMessage) => {
    if (socket !== null && context().admitted) return socket.send(message);

    if (queued.length < MAX_QUEUED) queued.push(message);
  };

  /** iOS: admission overdue, input unavailable, or a barrier stuck or failed. */
  const stalledNow = (now: number) => {
    const { admitted, inputUnavailable } = context();

    return (
      inputUnavailable ||
      (admitted ? watch.stalled(now) : now - socketOpenedAt >= LIVENESS.answerWithinMs)
    );
  };

  const barrier = () => {
    if (!ios || !context().admitted) return;
    deliver(iosInput.barrier(watch.sent(clock.now())));
  };

  const teardown = () => {
    stopVideo();
    stopVideo = () => {};

    socket?.close();
    socket = null;
    queued = [];
  };

  const effect = (emitted: StreamEmitted) => {
    switch (emitted.type) {
      case "open":
        return open(emitted.generation, emitted.format);
      case "teardown":
        return teardown();
      case "schedule":
        cancelRetry = clock.after(emitted.wait, () => {
          cancelRetry = () => {};

          dispatch({ type: "retry" });
        });

        return;
      case "cancelRetry":
        cancelRetry();
        cancelRetry = () => {};

        return;
      case "flush":
        watch = barrierWatch();
        queued.splice(0).forEach(deliver);

        return barrier();
    }
  };

  /** Steps the machine and runs what it emitted; false when the event was stale or ignored. */
  function dispatch(event: StreamEvent) {
    const step = streams.step(key, event);

    for (const emitted of step.emitted) if (isStreamEmitted(emitted)) effect(emitted);
    report();

    return step.handled;
  }

  /** A frame of `generation`: true when it's current and may paint. */
  const frame = (generation: number) => () => {
    if (!dispatch({ type: "frame", generation })) return false;
    lastFrameAt = clock.now();

    return true;
  };

  const openAvcc = (generation: number) => {
    const demux = avccDemuxer();
    const failed = decoderEvent(generation);
    const decoder = avccDecoder({ painter, failed: (f, m) => void dispatch(failed(f, m)) });
    const live = frame(generation);
    const drop = (detail: string) => void dispatch({ type: "drop", generation, detail });

    const stop = transport.video(target, "avcc", {
      bytes: (chunks) => {
        for (const bytes of chunks) {
          const read = demux.push(bytes);

          if (read.kind === "invalid") return drop("The video stream broke.");

          for (const chunk of read.chunks) if (live()) decoder.push(chunk);
        }
      },
      end: (error) => drop(error?.message ?? "The video stream ended."),
    });

    return () => {
      stop();
      decoder.close();
    };
  };

  const openMjpeg = (generation: number) => {
    const parse = mjpegParser();
    const fresh = freshFrames();
    const paint = jpegPainter(painter, false);
    const live = frame(generation);
    const drop = (detail: string) => void dispatch({ type: "drop", generation, detail });

    return transport.video(target, "mjpeg", {
      bytes: (chunks) => {
        for (const bytes of chunks) {
          const read = parse.push(bytes);

          if (read.kind === "invalid") return drop("The video stream broke.");

          for (const jpeg of fresh(read.frames)) if (live()) paint(jpeg);
        }
      },
      end: (error) => drop(error?.message ?? "The video stream ended."),
    });
  };

  const onIosMessage = (generation: number, data: Uint8Array) => {
    const event = readIos(data);

    if (event.kind === "admitted") dispatch({ type: "admitted", generation });
    else if (event.kind === "config") {
      orientation = event.config.orientation;
      dispatch({ type: "config", generation, inputUnavailable: event.config.inputUnavailable });
      dispatch({ type: "liveness", generation, stalled: stalledNow(clock.now()) });
    } else if (event.kind === "barrier") {
      watch.answered(event.requestId, event.ok);
      dispatch({ type: "liveness", generation, stalled: stalledNow(clock.now()) });
    }
  };

  const openSocket = (generation: number, android: ReturnType<typeof annexBDecoder> | null) => {
    const live = frame(generation);

    socketOpenedAt = clock.now();
    socket = transport.socket(target, {
      // Android admits at once; iOS waits for 0x83.
      open: () => void (ios || dispatch({ type: "admitted", generation })),
      message: (message) => {
        if (message.kind !== "binary") return;

        if (ios) return onIosMessage(generation, message.data);

        if (live()) android?.push(message.data);
      },
      // 1013: the session isn't running, or 8 input sockets are already open.
      closed: (code, reason) =>
        void dispatch({
          type: "drop",
          generation,
          detail:
            code === 1013
              ? "The Simulator isn't taking input yet."
              : reason || `Input closed (${code}).`,
        }),
    });
  };

  function open(generation: number, format: VideoFormat) {
    painter.reset();

    if (!ios) {
      const failed = decoderEvent(generation);
      const decoder = annexBDecoder({ painter, failed: (f, m) => void dispatch(failed(f, m)) });

      lastFrameAt = clock.now();
      stopVideo = decoder.close;
      openSocket(generation, decoder);

      return;
    }

    stopVideo = format === "mjpeg" ? openMjpeg(generation) : openAvcc(generation);
    openSocket(generation, null);
  }

  const tick = () => {
    const snapshot = streams.get(key);

    if (snapshot.value !== "live") return;
    const now = clock.now();
    const { generation } = snapshot.context;

    if (!ios)
      return void dispatch({
        type: "liveness",
        generation,
        stalled: now - lastFrameAt >= ANDROID_SILENCE_MS,
      });

    if (watch.due(now)) barrier();
    dispatch({ type: "liveness", generation, stalled: stalledNow(now) });
  };

  const stopTick = clock.every(TICK_MS, tick);

  dispatch({
    type: "start",
    format: formatFor(ios, transport.local, input.preferMjpeg === true),
    fallback: ios && transport.local,
  });

  const send = (
    planned: ReadonlyArray<{ readonly at: number; readonly message: SimulatorSocketMessage }>
  ) => {
    for (const { at, message } of planned) {
      // Each waits for the one before, so a held tap's end can't pass a later begin.
      lastSendAt = lastSendAt.then(
        () =>
          new Promise<void>((done) => {
            const wait = at - clock.now();

            if (wait <= 0) return done(deliver(message));
            clock.after(wait, () => done(deliver(message)));
          })
      );
    }
  };

  const touchMessage = (type: "begin" | "move" | "end", x: number, y: number) =>
    ios ? iosInput.touch(type, x, y) : androidInput.touch(type, x, y);

  return {
    send,
    touch: (type, x, y, at) => {
      send([{ at, message: touchMessage(type, x, y) }]);

      // The touch reached HID once this is answered (spike: within 3 ms).
      if (type === "end" && ios) lastSendAt = lastSendAt.then(barrier);
    },
    button: (button) => deliver(ios ? iosInput.button(button) : androidInput.button(button)),
    rotate: () => {
      if (ios) deliver(iosInput.orientation(rotatedLeft(orientation)));
    },
    key: (type, code) => {
      if (ios) {
        if (code.usage !== null)
          deliver(iosInput.key(type, code.usage, code.key.length === 1 ? code.key : undefined));

        return;
      }

      if (code.android !== null) deliver(androidInput.key(code.android, type));
      else if (type === "down" && code.key.length === 1) deliver(androidInput.text(code.key));
    },
    scroll: (scroll) => {
      if (ios) deliver(iosInput.scroll(scroll));
    },
    reconnect: () => void dispatch({ type: "reconnect" }),
    dispose: () => {
      stopTick();
      dispatch({ type: "dispose" });
      streams.forget(key);
    },
  };
};
