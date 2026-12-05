import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { PullDetailView } from "../../../../../shared/github.ts";
import type { PullOverviewView } from "../model/types.ts";
import { PullOverview } from "./OverviewTab.tsx";

afterEach(cleanup);

const DETAIL: PullDetailView = {
  id: "PR_1",
  number: 88,
  title: "Fix the render loop",
  body: "",
  url: "https://github.com/work-org/app/pull/88",
  repo: "work-org/app",
  state: "open",
  isDraft: false,
  author: { login: "gavin", avatarUrl: "" },
  viewerLogin: "lucas",
  viewerCanApprove: true,
  headRefName: "fix",
  headRefOid: "4f2c1a9e3b7d",
  baseRefName: "main",
  baseRefOid: "9d81c0a",
  commits: 1,
  files: [],
  threads: [],
  pendingReview: null,
  accountId: 1,
};

const OVERVIEW: PullOverviewView = {
  body: "Turns the selector stable.",
  timeline: [],
  commits: [],
  checkRuns: [],
  botSummary: null,
  viewerLastReview: null,
  published: null,
};

const WALKTHROUGHS = { full: null, delta: null, prompts: [] };

// A pull whose Review surface no risk run has filled yet once looped React (#185, ENG-1157).
test("a pull's overview renders before its Review surface exists", () => {
  render(
    <PullOverview
      subjectKey="pull:work-org/app#88:never-filled"
      pull={{ repo: { owner: "work-org", name: "app" }, number: 88 }}
      detail={DETAIL}
      overview={OVERVIEW}
      walkthroughs={WALKTHROUGHS}
      paths={[]}
      now={Date.parse("2026-12-04T19:00:00.000Z")}
      onConversation={() => undefined}
      onRun={null}
      onNotNow={null}
      onStop={null}
      onRetry={null}
      onOtherHost={null}
      onReviewChanges={() => undefined}
    />
  );

  expect(screen.getByText("Turns the selector stable.")).not.toBeNull();
});
