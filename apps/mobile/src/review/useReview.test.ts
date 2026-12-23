import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { RiskSummaryId, TurnId } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { session } from "../thread/daemon.testing.ts";
import { summary } from "./review.testing.ts";
import { loadersOf } from "./useReview.ts";

/** The Risk Summary calls a review makes, in order. */
const callsOf = async (summaryId: RiskSummaryId | null) => {
  const calls: Array<string> = [];

  const run = () => {
    calls.push("run");

    return Effect.succeed(summary("completed"));
  };

  const watch = (ask: { readonly summaryId: string }) => {
    calls.push(`watch ${ask.summaryId}`);

    return Stream.make(summary("completed"));
  };

  const fakes = {
    // SAFETY: the loader runs it as an Effect and reads only the summary.
    "review.runRiskSummary": run as DaemonClient["review.runRiskSummary"],
    // SAFETY: the loader watches it as a Stream (AsQueue false), which is what this returns.
    "review.watchRiskSummary": watch as DaemonClient["review.watchRiskSummary"],
  };

  // SAFETY: a review's risk loader calls only these two.
  const client = fakes as DaemonClient;

  await Effect.runPromise(
    loadersOf(summaryId).risk(client, session(), TurnId.make("t-0")).pipe(Stream.runDrain)
  );

  return calls;
};

test("a review given the Host's Risk Summary follows it and never starts one (ENG-1680)", async () => {
  expect(await callsOf(RiskSummaryId.make("rs-9"))).toEqual(["watch rs-9"]);
  expect(await callsOf(null)).toEqual(["run", `watch ${summary("completed").id}`]);
});
