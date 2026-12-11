import "../../../test/dom.testing.ts";
import { ReviewCheckout, ReviewCheckoutId, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { OpenPull } from "../../../../shared/api.ts";
import { Subjects } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { emptyHostModel } from "../../../store/hostModel.ts";
import {
  type AppState,
  type AppStore,
  type Connection,
  initialState,
} from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { pullDetail, pullList, pullRow } from "../../../test/github.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { pullsStore } from "../../pulls/store.ts";
import { checkoutMemory } from "../checkout/store.ts";
import { PullReview } from "./PullReview.tsx";

let pulls = 0;

let pull: OpenPull;

let app: AppStore;

let bridge: FakeBridge;

const REMOVED = /Its review checkout was removed/;

const fetching = () =>
  new ReviewCheckout({
    id: ReviewCheckoutId.make(`c-${pull.number}`),
    workspaceId: WorkspaceId.make("w1"),
    subject: Subjects.PullRequest({
      pullRequest: { repo: { host: "github.com", ...pull.repo }, number: pull.number },
      baseRef: "main",
    }),
    path: `/code/atlas.worktrees/.review/pr-${pull.number}`,
    state: "fetching",
    blocked: null,
    head: null,
    mergeBase: null,
    latestHead: "head1",
    latestBase: "base1",
    reviewedHead: null,
    reviewedMergeBase: null,
    openedAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  });

const mount = async () => {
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

  render(<PullReview subject={{ kind: "pull", pull }} />, { wrapper });
  // The detail answers, then the checkout is asked for.
  await act(async () => undefined);
  await act(async () => undefined);
};

const placeholder = () => screen.getByTestId("review-waiting").textContent ?? "";

beforeEach(() => {
  pulls += 1;
  pull = { repo: { owner: "acme", name: "atlas" }, number: 8000 + pulls, pullId: `PR_${pulls}` };
  bridge = installFakeBridge();
  bridge.answerOk("github.pull.detail", pullDetail({ id: pull.pullId ?? "", number: pull.number }));
  bridge.refuse("github.pull.compare", { code: "GitHubError", message: "not now" });
  bridge.refuse("github.pull.actions", { code: "GitHubError", message: "not now" });
  pullsStore.setState({
    list: pullList([
      pullRow({ number: pull.number, workspaces: [{ hostKey: "h1", workspaceId: "w1" }] }),
    ]),
  });
  app = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...hostView("h1", "connected"), label: "Studio" }],
    hostModels: { h1: emptyHostModel },
  }));
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  pullsStore.setState(pullsStore.getInitialState());
  checkoutMemory.setState({ lastHost: {} });
});

test("first open checks out on the Host and says so until the Host shows the checkout", async () => {
  await mount();

  expect(bridge.sent("dispatch")).toHaveLength(1);
  expect(placeholder()).toContain("Checking out on Studio");
  expect(placeholder()).not.toMatch(REMOVED);

  const checkout = fetching();

  act(() =>
    app.setState({
      hostModels: {
        h1: { ...emptyHostModel, reviewCheckouts: new Map([[checkout.id, checkout]]) },
      },
    })
  );
  expect(placeholder()).toContain("Checking out on Studio");

  // Once the Host showed it, a checkout that is gone was removed.
  act(() => app.setState({ hostModels: { h1: emptyHostModel } }));
  expect(placeholder()).toMatch(REMOVED);
});

test("a refused first checkout says the host couldn't, never that it was removed", async () => {
  bridge.refuse("dispatch", { code: "CommandRejected", message: "CommandRejected: no space" });
  await mount();

  expect(placeholder()).toContain("Its host couldn’t check it out");
  expect(placeholder()).not.toMatch(REMOVED);
});
