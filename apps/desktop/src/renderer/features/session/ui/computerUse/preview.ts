/**
 * A session's window preview as one machine (11-8, ADR 0145): waiting for the first frame,
 * frames, idle and empty, with whether the Host has live capture and whether a frame was
 * painted. One snapshot per open view and target, so another session never shows this one's.
 */
import type { AppWindow, PreviewIdleReason } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";

export interface PreviewContext {
  /** False once the Host says it has no live capture; null until it says either. */
  readonly live: boolean | null;
  /** A frame of this target is on the canvas. */
  readonly painted: boolean;
  readonly window: AppWindow | null;
  /** A still frame's time; null for live frames. */
  readonly stillAt: string | null;
  readonly reason: PreviewIdleReason | null;
}

type Ctx = { readonly context: PreviewContext };

type Frame = { readonly window: AppWindow | null };

/** A batch from the live watch: its newest frame, then an idle reason when it ends on one. */
const watched = ({
  context,
  event,
}: Ctx & {
  readonly event: { readonly frame: Frame | null; readonly idle: PreviewIdleReason | null };
}) => {
  const painted = context.painted || event.frame !== null;
  const window = event.frame?.window ?? context.window;
  const live = { ...context, live: true, painted, window };

  if (event.idle !== null)
    return { target: "idle" as const, context: { ...live, reason: event.idle } };

  return event.frame === null
    ? { context: live }
    : { target: "frames" as const, context: { ...live, stillAt: null, reason: null } };
};

/** The Host has no live capture (NoLive, or the watch ended in an error): stills from now on. */
const noLive = ({ context }: Ctx) => ({ context: { ...context, live: false } });

const still = ({
  context,
  event,
}: Ctx & {
  readonly event: { readonly window: AppWindow | null; readonly capturedAt: string };
}) => ({
  target: "frames" as const,
  context: {
    ...context,
    painted: true,
    window: event.window,
    stillAt: event.capturedAt,
    reason: null,
  },
});

/** A still request found nothing: a frame already shown stays; without one there is none. */
const stillNone = ({ context }: Ctx) =>
  context.painted ? undefined : { target: "empty" as const };

const ON = { watched, noLive, still, stillNone };

export const previewMachine = createMachine({
  id: "preview",
  schemas: {
    context: types<PreviewContext>(),
    events: {
      watched: types<{ readonly frame: Frame | null; readonly idle: PreviewIdleReason | null }>(),
      noLive: types<Record<never, never>>(),
      still: types<{ readonly window: AppWindow | null; readonly capturedAt: string }>(),
      stillNone: types<Record<never, never>>(),
    },
  },
  context: { live: null, painted: false, window: null, stillAt: null, reason: null },
  initial: "waiting",
  states: {
    waiting: { on: ON },
    frames: { on: ON },
    idle: { on: ON },
    empty: { on: ON },
  },
});

export const previews = createMachineStore(previewMachine);
