import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { pullDetail } from "../../../../test/github.testing.ts";
import type { PullDetail } from "../../data/pullDetail.ts";
import { PaneView, paneViewOf } from "./pane.ts";
import { PULL_TABS } from "./tabs.ts";

const details: ReadonlyArray<PullDetail> = [
  { kind: "loading" },
  { kind: "ok", detail: pullDetail({ id: "PR_1", number: 1 }) },
  { kind: "failed", error: { code: "GitHubError", message: "Bad credentials" } },
];

const domains = { subject: ["pull", "session"], tab: PULL_TABS, detail: details } as const;

test("a pull request's tab beside Changes always shows something, and a failed detail says so", () => {
  forEveryCombination(domains, (input) => {
    const view = paneViewOf(input);

    if (input.tab === "changes") {
      expect(PaneView.$is("Changes")(view)).toBe(true);

      return;
    }

    if (input.subject === "session") {
      expect(PaneView.$is("SessionOverview")(view)).toBe(true);

      return;
    }

    const tag = { loading: "ReadingPull", ok: "PullTab", failed: "PullUnreadable" } as const;

    expect(PaneView.$is(tag[input.detail.kind])(view)).toBe(true);
  });
});
