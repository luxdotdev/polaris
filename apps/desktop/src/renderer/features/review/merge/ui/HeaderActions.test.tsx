import "../../../../test/dom.testing.ts";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PullActionsView } from "../../../../../shared/githubActions.ts";
import type { Result } from "../../../../../shared/api.ts";
import { pullDetail } from "../../../../test/github.testing.ts";
import { type Harness, mount, setUp, settle, tearDown } from "../../checkout/harness.testing.tsx";
import { actionsStore, refreshActions } from "../data/store.ts";
import { HeaderActions } from "./HeaderActions.tsx";

const ACTIONS: PullActionsView = {
  merge: {
    pullId: "PR_88",
    number: 88,
    repo: "acme/atlas",
    state: "open",
    headRefName: "lin/ship-report",
    headRefOid: "f9985e2f9985e2f9985e2f9985e2f9985e2f9985",
    baseRefName: "main",
    viewerLogin: "lin",
    viewerCanMerge: true,
    blocks: [],
    checks: { total: 6, failing: 0, pending: 0 },
    methods: ["merge", "squash", "rebase"],
    defaultMethod: "squash",
    autoMerge: { available: false, enabled: null },
    messages: {
      merge: { title: "Merge pull request #88", body: "" },
      squash: { title: "Ship the report (#88)", body: "" },
    },
    branch: { name: "lin/ship-report", keep: null },
  },
  reviewers: { requested: [], reviewed: [], suggested: [], canRequest: true, author: "ada" },
};

const REFUSED: Result<PullActionsView> = {
  ok: false,
  error: { code: "GitHubError", message: "GitHub is unreachable" },
};

let h: Harness;

let answer: Result<PullActionsView>;

beforeEach(() => {
  h = setUp();
  answer = { ok: true, value: ACTIONS };
  h.bridge.answer("github.pull.actions", () => answer);
});

afterEach(() => {
  tearDown();
  actionsStore.setState({}, true);
});

const show = (detail: ReturnType<typeof pullDetail> | null) =>
  mount(
    h.app,
    <HeaderActions pull={h.pull} detail={detail} checkout={null} chip={null} primary={null} />
  );

const asked = () => h.bridge.sent("github.pull.actions").length;

test("the merge state is asked for before the pull request's detail arrives", async () => {
  await show(null);
  await settle();

  expect(asked()).toBe(1);
  expect(screen.queryByTestId("merge-open")).not.toBeNull();
});

test("a merge state that couldn't load says so and offers Retry, unlike an account that can't merge", async () => {
  answer = REFUSED;
  await show(pullDetail({ number: h.pull.number }));
  await settle();

  const retry = screen.getByTestId("merge-retry");

  expect(retry.textContent).toContain("Couldn’t load merge");
  expect(screen.queryByTestId("merge-open")).toBeNull();

  answer = { ok: true, value: ACTIONS };
  act(() => {
    fireEvent.click(retry);
  });
  await settle();

  expect(screen.queryByTestId("merge-retry")).toBeNull();
  expect(screen.queryByTestId("merge-open")).not.toBeNull();
});

test("a refresh that fails after a load marks the merge state as not current", async () => {
  await show(pullDetail({ number: h.pull.number }));
  await settle();
  expect(screen.queryByTestId("merge-retry")).toBeNull();

  answer = REFUSED;
  await act(() => refreshActions(h.pull));

  expect(screen.queryByTestId("merge-open")).not.toBeNull();
  expect(screen.getByTestId("merge-retry").textContent).toContain("Not refreshed");
});

test("an account that can't merge sees no Merge and no Retry", async () => {
  answer = { ok: true, value: { ...ACTIONS, merge: { ...ACTIONS.merge, viewerCanMerge: false } } };
  await show(pullDetail({ number: h.pull.number }));
  await settle();

  expect(screen.queryByTestId("merge-open")).toBeNull();
  expect(screen.queryByTestId("merge-retry")).toBeNull();
});
