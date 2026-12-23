import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { type RiskSummary, RiskSummaryRef } from "@polaris/protocol";
import { Effect } from "effect";
import { mockNative } from "../../settings/telemetry/render.testing.ts";
import { turn } from "../../thread/daemon.testing.ts";
import { turnReview } from "../review.testing.ts";

mockNative();

const { cachedRisk } = await import("./useQueueTurns.tsx");

const ended = turn(1, {
  checkpointAfter: "refs/polaris/checkpoints/s/t/after",
  checkpointAfterCommit: "84d3a0e",
});

const about = turnReview(ended);

/** A Host that, as the Daemon does, keeps `held` by the Turn's commit and knows no ref. */
const host = (held: RiskSummary) => {
  const ask = ({ ref }: { readonly ref: RiskSummaryRef }) =>
    Effect.succeed(RiskSummaryRef.guards.LatestAt(ref) && ref.head === "84d3a0e" ? held : null);

  // SAFETY: a stand-in for the one RPC the read makes, answering as its caller reads it.
  const only = { "review.riskSummary": ask as DaemonClient["review.riskSummary"] };

  // SAFETY: the read calls nothing else of the client.
  return { capabilities: ["review.latest-summary"], client: only as DaemonClient } as const;
};

test("a Turn already reviewed on another Client shows its review in the queue (ENG-1680)", () => {
  expect(Effect.runSync(cachedRisk(host(about), "/repo", ended))).toEqual({
    kind: "summary",
    summary: about,
  });
});

test("the rules alone don't make a Turn reviewed", () => {
  const rules = turnReview(ended, "skipped");

  expect(Effect.runSync(cachedRisk(host(rules), "/repo", ended))).toEqual({ kind: "unreviewed" });
});
