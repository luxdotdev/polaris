import { expect, test } from "bun:test";
import type { WalkthroughActions } from "../ui/Walkthrough.tsx";
import { walkthroughActionsFor } from "./walkthroughClient.ts";

const runSummary = () => undefined;

const ACTIONS: WalkthroughActions = {
  onRun: runSummary,
  onNotNow: () => undefined,
  onStop: () => undefined,
  onRetry: () => undefined,
  onOtherHost: () => undefined,
  onReviewChanges: () => undefined,
};

test("the Desktop App keeps every walkthrough action", () => {
  expect(walkthroughActionsFor(ACTIONS, true)).toBe(ACTIONS);
});

test("the Web App has no Stop or Reviewer settings, and Retry runs the risk summary again", () => {
  const web = walkthroughActionsFor(ACTIONS, false);

  expect([web.onStop, web.onOtherHost, web.onRetry, web.onRun]).toEqual([
    null,
    null,
    runSummary,
    runSummary,
  ]);
  expect(web.onReviewChanges).toBe(ACTIONS.onReviewChanges);
});
