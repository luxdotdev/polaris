import { expect, test } from "bun:test";
import type { DaemonClient } from "@polaris/client/rpc";
import { NotFound, type RiskSummary } from "@polaris/protocol";
import { Effect } from "effect";
import type { SummaryHost } from "../../duo/turnSummary.ts";
import { mount } from "../../hookHarness.testing.ts";
import { summary, turnReview } from "../../review/review.testing.ts";
import { turn } from "../../thread/daemon.testing.ts";
import { useSummaryRead } from "./useSummaryRead.ts";

/** One connection, whose every ask answers `held`, or fails for "broken". */
const connection = (held: RiskSummary | "broken"): SummaryHost => {
  const ask = () =>
    held === "broken"
      ? Effect.fail(new NotFound({ what: "summary", id: "x" }))
      : Effect.succeed(held);

  // SAFETY: a stand-in for the one RPC the read makes, answering as its caller reads it.
  const only = { "review.riskSummary": ask as DaemonClient["review.riskSummary"] };

  // SAFETY: the read calls nothing else of the client.
  return { capabilities: ["review.latest-summary"], client: only as DaemonClient };
};

const first = turn(1, { checkpointAfterCommit: "84d3a0e" });

const next = turn(2, { checkpointAfterCommit: "91fe210" });

test("a re-read that fails after a reconnect keeps the open review (ENG-1680)", async () => {
  let live = connection(turnReview(first));
  let latest = first;
  const pane = mount(() => useSummaryRead(live, "/repo", latest));

  await pane.settle();
  expect(pane.current()).toEqual({ summaryId: summary("completed").id });

  live = connection("broken");
  pane.rerender();
  await pane.settle();
  expect(pane.current()).toEqual({ summaryId: summary("completed").id });

  // Another Turn has nothing held, so its failed read offers Review turn.
  latest = next;
  pane.rerender();
  expect(pane.current()).toBe("pending");
  await pane.settle();
  expect(pane.current()).toBe("none");
});
