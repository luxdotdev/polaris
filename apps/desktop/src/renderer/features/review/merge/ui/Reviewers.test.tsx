import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Result } from "../../../../../shared/api.ts";
import type { ReviewersView, ReviewerView } from "../../../../../shared/githubActions.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { setPanelOpen } from "../data/panels.ts";
import { clearReviewerChanges } from "../data/reviewers.ts";
import { actionsStore } from "../data/store.ts";
import { Reviewers } from "./Reviewers.tsx";

const PULL = { repo: { owner: "acme", name: "atlas" }, number: 88 };

const VIEW: ReviewersView = {
  requested: [{ kind: "user", login: "ada", name: "Ada" }],
  reviewed: [],
  suggested: [
    { kind: "user", login: "ken", name: "Ken" },
    { kind: "user", login: "mae", name: "Mae" },
  ],
  canRequest: true,
  author: "lin",
};

type Held<T> = Array<(result: Result<T>) => void>;

let bridge: FakeBridge;

let searches: Held<ReadonlyArray<ReviewerView>>;

let changes: Held<null>;

beforeEach(() => {
  bridge = installFakeBridge();
  searches = [];
  changes = [];
  bridge.answer("github.reviewers.search", () => new Promise((resolve) => searches.push(resolve)));
  bridge.answer("github.reviewers.request", () => new Promise((resolve) => changes.push(resolve)));
  bridge.refuse("github.pull.actions", { code: "GitHubError", message: "not now" });
  setPanelOpen("reviewers", true);
});

afterEach(() => {
  cleanup();
  setPanelOpen("reviewers", false);
  clearReviewerChanges();
  actionsStore.setState({}, true);
  standInBridge(null);
});

const panel = () => screen.getByTestId("reviewers-panel");

const settle = (ms = 0) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

/** Types a query and waits out the search's debounce, so its request is out. */
const search = async (query: string) => {
  act(() => {
    fireEvent.change(screen.getByPlaceholderText("Search people and teams"), {
      target: { value: query },
    });
  });
  await settle(250);
};

const answerSearch = async (result: Result<ReadonlyArray<ReviewerView>>) => {
  await act(async () => {
    searches.shift()?.(result);
    await Promise.resolve();
  });
};

const candidates = () => screen.queryAllByTestId("reviewer-candidate").map((r) => r.textContent);

test("while a search is out, the list says it is searching and lists no unfiltered suggestions", async () => {
  render(<Reviewers pull={PULL} view={VIEW} viewer="lin" />);
  await search("zed");

  expect(candidates()).toEqual([]);
  expect(panel().textContent).toContain("Searching…");
  expect(panel().textContent).not.toContain("Matches");
});

test("a failed search says so instead of listing GitHub's suggestions", async () => {
  render(<Reviewers pull={PULL} view={VIEW} viewer="lin" />);
  await search("zed");
  await answerSearch({ ok: false, error: { code: "GitHubError", message: "Search failed" } });

  expect(candidates()).toEqual([]);
  expect(panel().textContent).toContain("Search failed");
});

test("while a change is out, the rows are off and choosing another asks nothing", async () => {
  render(<Reviewers pull={PULL} view={VIEW} viewer="lin" />);
  const [ken, mae] = screen.getAllByTestId("reviewer-candidate");

  act(() => {
    if (ken !== undefined) fireEvent.click(ken);
  });
  await settle();
  act(() => {
    if (mae !== undefined) fireEvent.click(mae);
  });
  await settle();

  expect(bridge.sent("github.reviewers.request")).toHaveLength(1);
  expect(mae?.getAttribute("data-disabled")).toBe("true");
});

test("a refused change's message goes when a new search starts", async () => {
  render(<Reviewers pull={PULL} view={VIEW} viewer="lin" />);
  const [ken] = screen.getAllByTestId("reviewer-candidate");

  act(() => {
    if (ken !== undefined) fireEvent.click(ken);
  });
  await act(async () => {
    changes.shift()?.({ ok: false, error: { code: "GitHubError", message: "Ken can't review" } });
    await settle();
  });
  expect(panel().textContent).toContain("Ken can't review");

  await search("zed");

  expect(panel().textContent).not.toContain("Ken can't review");
});

test("another pull request opened with the same query searches it, never listing the last one's matches", async () => {
  const { rerender } = render(<Reviewers pull={PULL} view={VIEW} viewer="lin" />);

  await search("zed");
  await answerSearch({ ok: true, value: [{ kind: "user", login: "zed", name: "Zed" }] });
  expect(candidates()).toHaveLength(1);

  rerender(<Reviewers pull={{ ...PULL, number: 89 }} view={VIEW} viewer="lin" />);

  expect(candidates()).toEqual([]);
  expect(panel().textContent).toContain("Searching…");
});

test("a search that found no one to ask says so, without the people already asked", async () => {
  render(<Reviewers pull={PULL} view={VIEW} viewer="lin" />);
  await search("zed");
  await answerSearch({ ok: true, value: [] });

  expect(panel().textContent).toContain("No one else to ask");
  expect(screen.queryAllByTestId("reviewer-asked")).toEqual([]);
});

test("an account that can't ask lists who is asked, waiting, and offers no one to ask", () => {
  render(<Reviewers pull={PULL} view={{ ...VIEW, canRequest: false }} viewer="lin" />);

  expect(screen.getByTestId("reviewer-asked").textContent).toContain("waiting");
  expect(panel().textContent).not.toContain("No one else to ask");
  expect(candidates()).toEqual([]);
});
