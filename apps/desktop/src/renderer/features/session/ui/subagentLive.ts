/**
 * Whether a Subagent shown in Output works and whether what shows is current (11-6): one view
 * for its tab's moon, its pane's moon, status, clock, feed note and Stop, and its roster row.
 */
import type { SessionId } from "@polaris/protocol";
import { Data } from "effect";
import { useHostAway, useSession } from "../hooks.ts";
import type { SubagentFeed } from "../model/subagents.ts";
import { CATCHING_UP, useSubagentGate } from "./subagentGate.ts";

type Ended = "completed" | "failed" | "interrupted";

/** What its transcript can say about itself: current, loading, catching up, or its Host away. */
export type SubagentFeedView = Data.TaggedEnum<{
  Away: { readonly reason: string };
  Loading: Record<never, never>;
  CatchingUp: Record<never, never>;
  Current: { readonly empty: boolean };
}>;

export const SubagentFeedView = Data.taggedEnum<SubagentFeedView>();

export type SubagentLive = Data.TaggedEnum<{
  /** It works and what shows is current: the moon moves and the clock runs. */
  Working: Record<never, never>;
  /** It works, but its Host is away or its feed catching up: kept, dimmed and still. */
  Stilled: { readonly why: "away" | "catchingUp"; readonly reason: string };
  Done: { readonly status: Ended };
}>;

export const SubagentLive = Data.taggedEnum<SubagentLive>();

export interface SubagentLiveInput {
  /** The parent session's roster. */
  readonly status: "working" | Ended;
  /** A Polaris Subagent's own session runs a Turn (behind its open gate); false for a Harness's. */
  readonly ownWorking: boolean;
  /** A Polaris Subagent's own feed; undefined for a Harness's, which the parent's feed carries. */
  readonly feed: SubagentFeed | undefined;
  /** Why its Host is out of reach (Connection State); null when connected. */
  readonly away: string | null;
}

export const subagentFeedOf = (input: Pick<SubagentLiveInput, "feed" | "away">) => {
  if (input.away !== null) return SubagentFeedView.Away({ reason: input.away });

  if (input.feed === "loading") return SubagentFeedView.Loading();

  // Its own feed says away with the Host connected: the next Snapshot is on its way.
  if (input.feed === "stale" || input.feed === "away") return SubagentFeedView.CatchingUp();

  return SubagentFeedView.Current({ empty: input.feed === "empty" });
};

export const subagentLiveOf = (input: SubagentLiveInput): SubagentLive => {
  if (input.status !== "working" && !input.ownWorking)
    return SubagentLive.Done({ status: input.status });

  return SubagentFeedView.$match(subagentFeedOf(input), {
    Away: ({ reason }) => SubagentLive.Stilled({ why: "away", reason }),
    Loading: () => SubagentLive.Stilled({ why: "catchingUp", reason: CATCHING_UP }),
    CatchingUp: () => SubagentLive.Stilled({ why: "catchingUp", reason: CATCHING_UP }),
    Current: () => SubagentLive.Working(),
  });
};

export type SubagentClock = Data.TaggedEnum<{
  Running: Record<never, never>;
  Still: Record<never, never>;
  /** Its span, once it ended and is not working again. */
  Ended: { readonly endedAt: string };
  /** An end the roster didn't record. */
  None: Record<never, never>;
}>;

export const SubagentClock = Data.taggedEnum<SubagentClock>();

/** The clock: running only while Working, a span once Done; a restarted one runs again. */
export const subagentClockOf = (live: SubagentLive, endedAt: string | null): SubagentClock =>
  SubagentLive.$match(live, {
    Working: () => SubagentClock.Running(),
    Stilled: () => SubagentClock.Still(),
    Done: () => (endedAt === null ? SubagentClock.None() : SubagentClock.Ended({ endedAt })),
  });

/** A Polaris Subagent's own session runs a Turn: counted only behind its open gate. */
export const useOwnWorking = (hostKey: string, session: SessionId) => {
  const own = useSession(hostKey, session);
  const gate = useSubagentGate(hostKey, session);

  return (
    gate.ready && (own.session?.state === "working" || own.turns.at(-1)?.turn.status === "working")
  );
};

/** Why `hostKey` is away, as the view reads it; null when connected. */
export const useAway = (hostKey: string) => useHostAway(hostKey).away;
