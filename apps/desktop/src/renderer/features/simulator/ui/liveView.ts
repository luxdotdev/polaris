/**
 * What a booted Simulator's pane shows (14-9, ADR 0145): one decision from the attach, the
 * stream's status and the pane's restart.
 */
import { Data } from "effect";
import type { SimulatorStatus } from "../connection.ts";

/** A hub as one `Attached` gave it, with the epoch whose attach delivered it. */
export interface Hub {
  readonly epoch: number;
  readonly port: number;
  readonly token: string;
}

/** `simulator.attach`, folded: the hub's port and token once it's up. */
export type Attach =
  | { readonly kind: "starting" }
  | ({ readonly kind: "attached" } & Hub)
  | { readonly kind: "failed"; readonly detail: string };

/** What sits over the stream: at most one thing. */
export type Overlay = Data.TaggedEnum<{
  None: Record<never, never>;
  /** No frame yet: the bezel says it's connecting. */
  Connecting: Record<never, never>;
  /** The last frame, dimmed under a strip, while the stream comes back. */
  Reconnecting: Record<never, never>;
  /** Live, but input isn't reaching the Simulator: a strip over the undimmed frame. */
  Stalled: Record<never, never>;
}>;

export const Overlay = Data.taggedEnum<Overlay>();

export type LiveView = Data.TaggedEnum<{
  /** The attach or the stream failed; Restart is the way back. */
  Failed: { readonly detail: string };
  /** The hub isn't up yet: no port to stream from. */
  Starting: Record<never, never>;
  /** The stream is mounted on `hub`. */
  Streaming: { readonly hub: Hub; readonly overlay: Overlay };
}>;

export const LiveView = Data.taggedEnum<LiveView>();

export interface LiveInput {
  readonly attach: Attach;
  /** The pane's epoch; Restart bumps it. */
  readonly epoch: number;
  /** The status of the stream on the attach's hub (see `statusFor`); null before it reports. */
  readonly status: SimulatorStatus | null;
  readonly restarting: boolean;
}

const overlayOf = (status: SimulatorStatus | null, restarting: boolean): Overlay => {
  if (status?.screen == null) return Overlay.Connecting();

  if (restarting || status.phase === "reconnecting") return Overlay.Reconnecting();

  return status.phase === "live" && status.stalled ? Overlay.Stalled() : Overlay.None();
};

export const liveViewOf = ({ attach, epoch, status, restarting }: LiveInput): LiveView => {
  if (attach.kind === "failed") return LiveView.Failed({ detail: attach.detail });

  if (attach.kind === "starting") return LiveView.Starting();

  const hub: Hub = { epoch: attach.epoch, port: attach.port, token: attach.token };
  // A hub from before the restart: its failure is the restart's, and only a mounted stream stays.
  const stale = hub.epoch !== epoch;
  const failed = status?.phase === "failed";

  if (failed && !stale && !restarting) return LiveView.Failed({ detail: status.detail ?? "" });

  if (failed || (stale && status === null)) return LiveView.Starting();

  return LiveView.Streaming({ hub, overlay: overlayOf(status, restarting) });
};

/** A stream's last status, with the hub it streamed from. */
export interface Reported {
  readonly hub: Hub;
  readonly status: SimulatorStatus;
}

/** The status of the stream on `attach`'s hub: another hub's status says nothing about it. */
export const statusFor = (reported: Reported | null, attach: Attach): SimulatorStatus | null =>
  reported !== null &&
  attach.kind === "attached" &&
  reported.hub.epoch === attach.epoch &&
  reported.hub.port === attach.port &&
  reported.hub.token === attach.token
    ? reported.status
    : null;
