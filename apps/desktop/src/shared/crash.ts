/** Renderer crash details stay in the renderer, where the user can choose to copy them. */
import { MAX_CRASH_FRAMES } from "@polaris/telemetry/crash";
import { Schema } from "effect";

export const CRASH_MESSAGE_MAX = 2_000;

export const CRASH_STACK_MAX = 16_000;

/** Where the renderer saw it: an error boundary, `window` "error" or "unhandledrejection". */
export const RendererCrashKind = Schema.Literals(["boundary", "error", "unhandledrejection"]);

export type RendererCrashKind = typeof RendererCrashKind.Type;

export interface RendererCrashDetails {
  readonly kind: RendererCrashKind;
  readonly pane?: string;
  readonly message: string;
  readonly stack?: string;
  readonly componentStack?: string;
}

/** IPC contains only a crash kind and the count of opaque renderer frames. */
export const RendererCrash = Schema.Struct({
  kind: RendererCrashKind,
  externalFrames: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: MAX_CRASH_FRAMES })),
});

export type RendererCrash = typeof RendererCrash.Type;

export const decodeRendererCrash = Schema.decodeUnknownOption(RendererCrash);

/** Cuts a string to `max` characters, marking the cut. */
export const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;
