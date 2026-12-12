import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { PullActionsView } from "../../../../../shared/githubActions.ts";
import type { ActionsState } from "../data/store.ts";
import { HeaderView, headerViewOf } from "./header.ts";

const ERROR = { code: "GitHubError", message: "GitHub is unreachable" };

const actions = (input: {
  readonly open: boolean;
  readonly canMerge: boolean;
  readonly blocked: boolean;
  readonly canRequest: boolean;
}): PullActionsView => ({
  merge: {
    pullId: "PR_88",
    number: 88,
    repo: "acme/atlas",
    state: input.open ? "open" : "merged",
    headRefName: "lin/ship-report",
    headRefOid: "f9985e2",
    baseRefName: "main",
    viewerLogin: "lin",
    viewerCanMerge: input.canMerge,
    blocks: input.blocked ? [{ kind: "conflicts" }] : [],
    checks: { total: 0, failing: 0, pending: 0 },
    methods: ["squash"],
    defaultMethod: "squash",
    autoMerge: { available: false, enabled: null },
    messages: { merge: { title: "", body: "" }, squash: { title: "", body: "" } },
    branch: { name: "lin/ship-report", keep: null },
  },
  reviewers: {
    requested: [],
    reviewed: [],
    suggested: [],
    canRequest: input.canRequest,
    author: "ada",
  },
});

const stateOf = (fetch: string, view: PullActionsView): ActionsState => {
  if (fetch === "loading") return { kind: "loading" };

  if (fetch === "failed") return { kind: "failed", error: ERROR };

  return { kind: "ok", view, refreshFailed: fetch === "ok, refresh failed" ? ERROR : null };
};

const DOMAINS = {
  fetch: ["loading", "failed", "ok", "ok, refresh failed"],
  open: [false, true],
  canMerge: [false, true],
  blocked: [false, true],
  canRequest: [false, true],
};

test("Retry shows exactly when the last fetch failed, with or without a view before it", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = headerViewOf(stateOf(input.fetch, actions(input)));

    const retry =
      HeaderView.$is("Unavailable")(view) || (HeaderView.$is("Ready")(view) && view.stale !== null);

    expect(retry).toBe(input.fetch === "failed" || input.fetch === "ok, refresh failed");
  });
});

test("Merge shows exactly when a view loaded for an open pull request the account can merge", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = headerViewOf(stateOf(input.fetch, actions(input)));
    const merge = HeaderView.$is("Ready")(view) && view.merge.kind !== "hidden";
    const loaded = input.fetch === "ok" || input.fetch === "ok, refresh failed";

    expect(merge).toBe(loaded && input.open && input.canMerge);
  });
});

test("Reviewers show exactly when a view loaded and the pull request is open; asking needs triage", () => {
  forEveryCombination(DOMAINS, (input) => {
    const view = headerViewOf(stateOf(input.fetch, actions(input)));
    const loaded = input.fetch === "ok" || input.fetch === "ok, refresh failed";
    const shown = HeaderView.$is("Ready")(view) && view.reviewers;
    const request = HeaderView.$is("Ready")(view) && view.request;

    expect(shown).toBe(loaded && input.open);
    expect(request).toBe(loaded && input.open && input.canRequest);
  });
});
