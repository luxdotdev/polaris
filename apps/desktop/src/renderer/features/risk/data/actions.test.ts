import { RiskSummaryId } from "@polaris/protocol";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { askReviewer, askStore } from "./actions.ts";

const SUMMARY = RiskSummaryId.make("rs-1");

let bridge: FakeBridge;

let answers: Array<(answer: Result<RequestOutput<"review.askFinding">>) => void>;

beforeEach(() => {
  bridge = installFakeBridge();
  answers = [];
  askStore.setState({}, true);
  bridge.answer("review.askFinding", () => new Promise((resolve) => answers.push(resolve)));
});

afterEach(() => {
  for (const answer of answers.splice(0)) {
    answer({ ok: false, error: { code: "Unavailable", message: "closed" } });
  }

  standInBridge(null);
  askStore.setState({}, true);
});

test("a question sent twice before the first is answered reaches the Reviewer once", () => {
  void askReviewer("h1", SUMMARY, null, "Why is this risky?");
  void askReviewer("h1", SUMMARY, null, "Why is this risky?");

  expect(bridge.sent("review.askFinding")).toHaveLength(1);
  expect(askStore.getState()[SUMMARY]).toHaveLength(1);
});

test("once the first ask is settled, the next question goes out", async () => {
  const first = askReviewer("h1", SUMMARY, null, "Why?");

  answers.shift()?.({ ok: false, error: { code: "Unavailable", message: "host away" } });
  await first;
  void askReviewer("h1", SUMMARY, null, "Why again?");

  expect(bridge.sent("review.askFinding")).toHaveLength(2);
});
