/**
 * Whether a Subagent shown in Output works and whether what shows is current (11-6): one view
 * for its tab's moon and its pane's moon, status, clock and Stop, so they never disagree.
 */
import type { SessionId } from "@polaris/protocol";
import { Data } from "effect";
import { useHostAway, useSession } from "../hooks.ts";
import { feedStill, type SubagentFeed } from "../model/subagents.ts";
import { useSubagentGate } from "./subagentGate.ts";

type Ended = "completed" | "failed" | "interrupted";

export type SubagentLive = Data.TaggedEnum<{
  /** It works and what shows is current: the moon moves and the clock runs. */
  Working: Record<never, never>;
  /** It works, but its Host is away or its feed catching up: kept, dimmed and still. */
  Stilled: { readonly why: "away" | "catchingUp" };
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
  /** Its Host is away (Connection State). */
  readonly away: boolean;
}

export const subagentLiveOf = (input: SubagentLiveInput): SubagentLive => {
  if (input.status !== "working" && !input.ownWorking)
    return SubagentLive.Done({ status: input.status });

  if (input.away) return SubagentLive.Stilled({ why: "away" });

  return feedStill(input.feed)
    ? SubagentLive.Stilled({ why: "catchingUp" })
    : SubagentLive.Working();
};

export type SubagentClock = "running" | "still" | "ended" | "none";

/** The pane's clock: a span once it ended, running only while Working, none for an end not recorded. */
export const subagentClockOf = (live: SubagentLive, endedAt: string | null): SubagentClock => {
  if (endedAt !== null) return "ended";

  return SubagentLive.$match(live, {
    Working: () => "running" as const,
    Stilled: () => "still" as const,
    Done: () => "none" as const,
  });
};

/** A Polaris Subagent's own session runs a Turn: counted only behind its open gate. */
export const useOwnWorking = (hostKey: string, session: SessionId) => {
  const own = useSession(hostKey, session);
  const gate = useSubagentGate(hostKey, session);

  return (
    gate.ready && (own.session?.state === "working" || own.turns.at(-1)?.turn.status === "working")
  );
};

/** Whether `hostKey` is away, as the view reads it. */
export const useAway = (hostKey: string) => useHostAway(hostKey).away !== null;
