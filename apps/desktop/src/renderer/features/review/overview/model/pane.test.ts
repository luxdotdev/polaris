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

const PULL_VIEWS: ReadonlyArray<string> = ["ReadingPull", "PullUnreadable", "PullTab"];

test("Changes shows the diff alone, and only Changes does", () => {
  forEveryCombination(domains, (input) => {
    expect(PaneView.$is("Changes")(paneViewOf(input))).toBe(input.tab === "changes");
  });
});

test("an Agent Session never shows a pull request's reading, failure or tabs", () => {
  forEveryCombination({ ...domains, subject: ["session"] }, (input) => {
    expect(PULL_VIEWS).not.toContain(paneViewOf(input)._tag);
  });
});

test("a pull request's tab beside Changes is never blank, and a failure says what failed", () => {
  forEveryCombination({ ...domains, subject: ["pull"] }, (input) => {
    const view = paneViewOf(input);

    if (input.tab === "changes") return;
    expect(PULL_VIEWS).toContain(view._tag);

    if (input.detail.kind === "failed") expect(view).toMatchObject({ error: input.detail.error });
  });
});

test("a pull request's tab shows only a loaded detail, on the tab that was asked for", () => {
  forEveryCombination(domains, (input) => {
    const view = paneViewOf(input);

    if (!PaneView.$is("PullTab")(view)) return;
    expect(input.detail).toEqual({ kind: "ok", detail: view.detail });
    expect(input.tab).toBe(view.tab);
  });
});

test("while the detail is being read, a pull request's tab says so", () => {
  forEveryCombination({ ...domains, subject: ["pull"], detail: [{ kind: "loading" }] }, (input) => {
    if (input.tab !== "changes") expect(paneViewOf(input)).toEqual(PaneView.ReadingPull());
  });
});
