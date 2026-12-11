/**
 * What a booted Simulator's pane shows (14-9, ADR 0145): one decision from the attach, the
 * stream's status and the pane's restart.
 */
import { Data } from "effect";
import type { SimulatorStatus, StreamPhase } from "../connection.ts";

/** `simulator.attach`, folded: the hub's port and token once it's up. */
export type Attach =
  | { readonly kind: "starting" }
  | { readonly kind: "attached"; readonly port: number; readonly token: string }
  | { readonly kind: "failed"; readonly detail: string };

export type LiveView = Data.TaggedEnum<{
  /** The attach or the stream failed; Restart is the way back. */
  Failed: { readonly detail: string };
  /** The hub isn't up yet: no port to stream from. */
  Starting: Record<never, never>;
  /** The stream is mounted; a banner over the dimmed frame while it comes back. */
  Streaming: {
    readonly port: number;
    readonly token: string;
    readonly reconnecting: boolean;
    readonly painted: boolean;
  };
}>;

export const LiveView = Data.taggedEnum<LiveView>();

export interface LiveInput {
  readonly attach: Attach;
  /** The stream's phase this epoch; null before it reports. */
  readonly phase: StreamPhase | null;
  /** Why the stream failed or is reconnecting. */
  readonly detail: string | null;
  readonly painted: boolean;
  readonly restarting: boolean;
}

export const liveViewOf = (input: LiveInput): LiveView => {
  const { attach, phase, painted, restarting } = input;

  if (attach.kind === "failed") return LiveView.Failed({ detail: attach.detail });

  if (phase === "failed") return LiveView.Failed({ detail: input.detail ?? "" });

  if (attach.kind === "starting") return LiveView.Starting();

  return LiveView.Streaming({
    port: attach.port,
    token: attach.token,
    reconnecting: restarting || (painted && phase === "reconnecting"),
    painted,
  });
};

/** A stream's last status, with the epoch it was reported in. */
export interface Reported {
  readonly epoch: number;
  readonly status: SimulatorStatus;
}

/**
 * The status to show at `epoch`. A failed stream is unmounted and reports nothing more, so a
 * new epoch (Restart) drops its status; any other status belongs to a stream still mounted.
 */
export const statusAt = (reported: Reported | null, epoch: number): SimulatorStatus | null =>
  reported === null || (reported.epoch !== epoch && reported.status.phase === "failed")
    ? null
    : reported.status;
