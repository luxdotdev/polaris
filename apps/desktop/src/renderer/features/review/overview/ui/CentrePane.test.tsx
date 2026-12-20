import "../../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { OpenPull } from "../../../../../shared/api.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { pullDetail } from "../../../../test/github.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { refreshPullDetail } from "../../data/pullDetail.ts";
import { openReveals, revealInDiff, reveals } from "../../model/reveal.ts";
import { setTab, type TabId } from "../model/tabs.ts";
import { CentrePane } from "./CentrePane.tsx";

let pulls = 0;

let pull: OpenPull;

let bridge: FakeBridge;

const subjectKey = () => `pull:acme/atlas#${pull.number}`;

const mount = () => {
  const app = createStore<AppState>(() => initialState);

  const connection: Connection = {
    store: app,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const value = {
    connection,
    navigation: createNavigation({ app, storage: null }),
    commands: createCommandRegistry({ platform: "mac" }),
  };

  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <AppProvider value={value}>
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );

  return render(
    <CentrePane
      subjectKey={subjectKey()}
      slotProps={{ subject: { kind: "pull", pull }, checkout: null }}
      changes={<p>the diff</p>}
      files={null}
      viewed={null}
      session={null}
      mergeBase={null}
    />,
    { wrapper }
  );
};

beforeEach(() => {
  // Details are kept per pull request for the whole run, so each test takes a new one.
  pulls += 1;
  pull = { repo: { owner: "acme", name: "atlas" }, number: 7000 + pulls, pullId: `PR_${pulls}` };
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  reveals.clear();
});

const failFirstLoad = async () => {
  bridge.refuse("github.pull.detail", { code: "GitHubError", message: "Bad credentials" });
  await act(() => refreshPullDetail(pull, false));
};

const tabs: Array<TabId> = ["overview", "conversation", "commits", "checks"];

test.each(tabs)("a failed first load says so on %s, never reading forever", async (tab) => {
  setTab(subjectKey(), tab);
  mount();
  await failFirstLoad();

  expect(screen.queryByText("Reading the pull request…")).toBeNull();
  expect(screen.getByText("Couldn’t read the pull request")).not.toBeNull();
  expect(screen.getByText("Bad credentials")).not.toBeNull();
});

test("Try again reads the pull request and shows it", async () => {
  mount();
  await failFirstLoad();
  bridge.answerOk("github.pull.detail", pullDetail({ id: pull.pullId ?? "", number: pull.number }));

  await act(async () => screen.getByRole("button", { name: "Try again" }).click());

  expect(screen.queryByText("Couldn’t read the pull request")).toBeNull();
  expect(bridge.sent("github.pull.detail").at(-1)).toMatchObject({ refresh: true });
});

const person = { login: "mchen", bot: false, avatarUrl: "" };

const comment = (id: string, at: string) => ({
  kind: "comment" as const,
  id,
  at,
  url: "",
  author: person,
  body: "Looks close",
});

const commit = (oid: string) => ({
  oid,
  headline: `Commit ${oid}`,
  body: "",
  author: person,
  at: "2026-10-01T00:00:00.000Z",
  checks: null,
});

const loadDetail = async () => {
  const detail = pullDetail({
    id: pull.pullId ?? "",
    number: pull.number,
    timeline: [
      comment("c1", "2026-10-01T00:00:00.000Z"),
      comment("c2", "2026-10-03T00:00:00.000Z"),
    ],
    commitList: [commit("a1"), commit("b2"), commit("c3")],
    viewerLastReview: { at: "2026-10-02T00:00:00.000Z", commitOid: "a1" },
  });

  bridge.answerOk("github.pull.detail", detail);
  await act(() => refreshPullDetail(pull, false));
};

const tabText = (tab: TabId) => screen.getByTestId(`review-tab-${tab}`).textContent;

test("the tabs keep their counts and what's new when Changes is shown", async () => {
  mount();
  await loadDetail();

  const before = tabs.map(tabText);

  expect(tabText("commits")).toContain("3");
  expect(tabText("conversation")).toContain("1 new");

  act(() => setTab(subjectKey(), "changes"));

  expect(screen.getByTestId("review-centre").dataset.tab).toBe("changes");
  expect(tabs.map(tabText)).toEqual(before);
});

test.each(tabs)(
  "while reading and after a failure, %s's panel is the one its tab controls",
  async (tab) => {
    setTab(subjectKey(), tab);
    mount();

    const controlled = () => screen.getByTestId(`review-tab-${tab}`).getAttribute("aria-controls");

    const panel = () =>
      screen
        .getByText(/Reading the pull request…|Couldn’t read the pull request/)
        .closest("[role=tabpanel]");

    expect(panel()?.id).toBe(controlled() ?? "");
    await failFirstLoad();
    expect(panel()?.id).toBe(controlled() ?? "");
    expect(panel()?.getAttribute("aria-labelledby")).toBe(`review-tab-${tab}`);
  }
);

test("revealing a place in the diff shows Changes", () => {
  mount();
  const close = openReveals(subjectKey());

  act(() => revealInDiff("src/serve.ts", 4));

  expect(screen.getByTestId("review-centre").dataset.tab).toBe("changes");
  close();
});
