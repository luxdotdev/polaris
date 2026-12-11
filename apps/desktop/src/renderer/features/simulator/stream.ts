/**
 * One Simulator connection's lifecycle (14-10, ADR 0145) as a pure decider: which open is
 * current, retries, admission and stalled input. The connection runs what it emits.
 */
import { Schema } from "effect";
import { createMachine, type SnapshotFrom, type StateValue, types } from "xstate";
import type { Orientation } from "./protocol.ts";

export type VideoFormat = "avcc" | "mjpeg" | "annexb";

/** Retries after a drop, then the stream fails until `reconnect`. */
export const RETRY_MS = [500, 1000, 2000, 4000, 8000] as const;

export interface StreamContext {
  /** The current open; a callback from any other is stale and changes nothing. */
  readonly generation: number;
  /** Retries spent since the stream was last live. */
  readonly attempt: number;
  readonly format: VideoFormat;
  /** A local iOS Host: a decoder that can't decode AVCC falls back to MJPEG. */
  readonly fallback: boolean;
  /** The hub admitted input on the current socket. */
  readonly admitted: boolean;
  /** The hub's config says HID couldn't be set up for this Simulator. */
  readonly inputUnavailable: boolean;
  /** The Simulator's orientation, as the hub's latest current config said. */
  readonly orientation: Orientation | null;
  /** Input isn't reaching the Simulator; only ever true while live. */
  readonly stalled: boolean;
  readonly detail: string | null;
}

type Fenced<T = Record<never, never>> = { readonly generation: number } & T;

export type StreamEvent =
  | { readonly type: "start"; readonly format: VideoFormat; readonly fallback: boolean }
  | ({ readonly type: "frame" } & Fenced)
  | ({ readonly type: "drop" } & Fenced<{ readonly detail: string }>)
  | ({ readonly type: "unsupported" } & Fenced<{ readonly detail: string }>)
  | ({ readonly type: "admitted" } & Fenced)
  | ({ readonly type: "config" } & Fenced<{
      readonly inputUnavailable: boolean;
      readonly orientation: Orientation | null;
    }>)
  | ({ readonly type: "liveness" } & Fenced<{ readonly stalled: boolean }>)
  | { readonly type: "retry" }
  | { readonly type: "reconnect" }
  | { readonly type: "dispose" };

type Of<T extends StreamEvent["type"]> = Omit<Extract<StreamEvent, { type: T }>, "type">;

const HANDLED = {};

const INITIAL: StreamContext = {
  generation: 0,
  attempt: 0,
  format: "avcc",
  fallback: false,
  admitted: false,
  inputUnavailable: false,
  orientation: null,
  stalled: false,
  detail: null,
};

/** A fresh open's context: nothing admitted or stalled on it yet. */
const opened = (context: StreamContext): StreamContext => ({
  ...context,
  generation: context.generation + 1,
  admitted: false,
  inputUnavailable: false,
  stalled: false,
});

const closed = (context: StreamContext): StreamContext => ({
  ...context,
  admitted: false,
  stalled: false,
});

type Enqueue = { readonly emit: (event: StreamEmitted) => void };

const Format = Schema.Literals(["avcc", "mjpeg", "annexb"]);

/** What the machine emits: the effects for the connection to run. */
export const StreamEmitted = Schema.Union([
  Schema.Struct({ type: Schema.Literal("open"), generation: Schema.Number, format: Format }),
  Schema.Struct({ type: Schema.Literal("teardown") }),
  Schema.Struct({ type: Schema.Literal("schedule"), wait: Schema.Number }),
  Schema.Struct({ type: Schema.Literal("cancelRetry") }),
  Schema.Struct({ type: Schema.Literal("flush") }),
]);

export type StreamEmitted = typeof StreamEmitted.Type;

/** `step`'s emitted events come back untyped from XState; this reads them as the machine's. */
export const isStreamEmitted = Schema.is(StreamEmitted);

const dropTo = (context: StreamContext, detail: string, enq: Enqueue) => {
  enq.emit({ type: "teardown" });
  const wait = RETRY_MS[context.attempt];

  if (wait === undefined) return { target: "#failed", context: { ...closed(context), detail } };
  enq.emit({ type: "schedule", wait });

  return {
    target: "#waiting",
    context: { ...closed(context), attempt: context.attempt + 1, detail },
  };
};

const openAgain = (context: StreamContext, enq: Enqueue) => {
  const next = opened(context);

  enq.emit({ type: "open", generation: next.generation, format: next.format });

  return next;
};

/** The states with a stream and socket open, whose callbacks count when they're current. */
const OPEN = new Set<StateValue>(["connecting", "live", "reopening"]);

/** A callback the machine heeds: from the current open, while one is open. */
const current = (
  value: StateValue,
  context: StreamContext,
  event: { readonly generation: number }
) => OPEN.has(value) && event.generation === context.generation;

/** A decoder that can't decode: a local iOS Host's AVCC falls back to MJPEG, else a drop. */
const unsupported = (value: StateValue, context: StreamContext, detail: string, enq: Enqueue) => {
  if (!context.fallback || context.format !== "avcc") return dropTo(context, detail, enq);
  // MJPEG is the fallback on a local Host; a remote one never streams it (60× the bandwidth).
  enq.emit({ type: "teardown" });

  return {
    target: value === "connecting" ? "#connecting" : "#reopening",
    context: openAgain({ ...context, format: "mjpeg" }, enq),
  };
};

export const streamMachine = createMachine({
  id: "simulator-stream",
  schemas: {
    context: types<StreamContext>(),
    events: {
      start: types<Of<"start">>(),
      frame: types<Of<"frame">>(),
      drop: types<Of<"drop">>(),
      unsupported: types<Of<"unsupported">>(),
      admitted: types<Of<"admitted">>(),
      config: types<Of<"config">>(),
      liveness: types<Of<"liveness">>(),
      retry: types<Of<"retry">>(),
      reconnect: types<Of<"reconnect">>(),
      dispose: types<Of<"dispose">>(),
    },
    emitted: {
      open: types<{ readonly generation: number; readonly format: VideoFormat }>(),
      teardown: types<Record<string, never>>(),
      schedule: types<{ readonly wait: number }>(),
      cancelRetry: types<Record<string, never>>(),
      flush: types<Record<string, never>>(),
    },
  },
  context: INITIAL,
  initial: "idle",
  states: {
    idle: {
      on: {
        start: ({ context, event }, enq) => ({
          target: "#connecting",
          context: openAgain({ ...context, format: event.format, fallback: event.fallback }, enq),
        }),
      },
    },
    connecting: { id: "connecting" },
    live: { id: "live" },
    /** Reconnecting: the retry timer is pending, nothing is open. */
    waiting: {
      id: "waiting",
      on: {
        retry: ({ context }, enq) => ({ target: "#reopening", context: openAgain(context, enq) }),
      },
    },
    /** Reconnecting: opened again, no frame yet. */
    reopening: { id: "reopening" },
    failed: { id: "failed" },
    disposed: { id: "disposed", type: "final" },
  },
  on: {
    frame: ({ context, event, value }) => {
      if (!current(value, context, event)) return undefined;

      // Live from connecting or coming back: its retries start over.
      return value === "live"
        ? HANDLED
        : { target: "#live", context: { ...context, attempt: 0, detail: null } };
    },
    drop: ({ context, event, value }, enq) =>
      current(value, context, event) ? dropTo(context, event.detail, enq) : undefined,
    unsupported: ({ context, event, value }, enq) =>
      current(value, context, event) ? unsupported(value, context, event.detail, enq) : undefined,
    admitted: ({ context, event, value }, enq) => {
      if (!current(value, context, event)) return undefined;

      if (context.admitted) return HANDLED;
      enq.emit({ type: "flush" });

      return { context: { ...context, admitted: true } };
    },
    config: ({ context, event, value }) =>
      current(value, context, event)
        ? {
            context: {
              ...context,
              inputUnavailable: event.inputUnavailable,
              orientation: event.orientation,
            },
          }
        : undefined,
    // Only live hears liveness, so a stall never shows while connecting or coming back.
    liveness: ({ context, event, value }) => {
      if (!current(value, context, event)) return undefined;

      return value === "live" ? { context: { ...context, stalled: event.stalled } } : HANDLED;
    },
    reconnect: ({ context, value }, enq) => {
      if (value === "idle" || value === "disposed") return undefined;
      enq.emit({ type: "cancelRetry" });
      enq.emit({ type: "teardown" });

      return {
        target: "#connecting",
        context: openAgain({ ...context, attempt: 0, detail: null }, enq),
      };
    },
    dispose: ({ context, value }, enq) => {
      if (value === "disposed") return undefined;
      enq.emit({ type: "cancelRetry" });
      enq.emit({ type: "teardown" });

      return { target: "#disposed", context: closed(context) };
    },
  },
});

export type StreamSnapshot = SnapshotFrom<typeof streamMachine>;

export type StreamPhase = "connecting" | "live" | "reconnecting" | "failed";

/** The phase React hears; idle and disposed never report. */
export const phaseOf = (value: StreamSnapshot["value"]): StreamPhase => {
  switch (value) {
    case "live":
      return "live";
    case "waiting":
    case "reopening":
      return "reconnecting";
    case "failed":
      return "failed";
    default:
      return "connecting";
  }
};
