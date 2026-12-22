/**
 * The chip, its menu and the Publisher over a real app store and a fake bridge: a pull request,
 * its checkouts per Host, the PR list's Workspaces, and a live run tab.
 */
import "../../../test/dom.testing.ts";
import {
  HostId,
  HostInfo,
  ReviewCheckout,
  ReviewCheckoutBlock,
  ReviewCheckoutBlocker,
  ReviewCheckoutId,
  WorkspaceId,
} from "@polaris/protocol";
import { dismissToast } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { HostView, OpenPull } from "../../../../shared/api.ts";
import { Subjects } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { emptyHostModel, type HostModel } from "../../../store/hostModel.ts";
import { type AppState, type AppStore, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { pullDetail, pullList, pullRow } from "../../../test/github.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { pullsStore } from "../../pulls/store.ts";
import { drawerKey, drawers } from "../../terminal/store.ts";
import { refreshPullDetail } from "../data/pullDetail.ts";
import { clearCheckoutFlows } from "./actions.ts";
import { clearClones } from "./clone.ts";
import { runTabKey } from "./run.ts";
import { checkoutMemory } from "./store.ts";
import { clearChipMenus } from "./ui/menu.ts";

let pulls = 0;

export interface Harness {
  readonly pull: OpenPull;
  readonly app: AppStore;
  readonly bridge: FakeBridge;
}

/** A new pull request per test: details and reported heads are kept per pull request. */
export const setUp = (): Harness => {
  pulls += 1;

  const pull = {
    repo: { owner: "acme", name: "atlas" },
    number: 900 + pulls,
    pullId: `PR_${pulls}`,
  };

  const bridge = installFakeBridge();

  bridge.refuse("files.read", { code: "FileError", message: "no package.json" });
  bridge.refuse("files.stat", { code: "FileError", message: "missing" });
  bridge.refuse("github.pull.compare", { code: "GitHubError", message: "not now" });
  bridge.answerOk("github.pull.detail", pullDetail({ id: pull.pullId, number: pull.number }));

  return { pull, app: createStore<AppState>(() => initialState), bridge };
};

export const tearDown = () => {
  cleanup();
  standInBridge(null);
  pullsStore.setState(pullsStore.getInitialState());
  checkoutMemory.setState({ lastHost: {}, removed: {}, pullIds: {} });
  // Sonner replays toasts still active to the next file's Toaster.
  dismissToast();
  drawers.setState({}, true);
  clearCheckoutFlows();
  clearClones();
  clearChipMenus();
};

export const checkoutOf = (
  pull: OpenPull,
  patch: Partial<ConstructorParameters<typeof ReviewCheckout>[0]> = {}
) =>
  new ReviewCheckout({
    id: ReviewCheckoutId.make(`c-${pull.number}`),
    workspaceId: WorkspaceId.make("w1"),
    subject: Subjects.PullRequest({
      pullRequest: { repo: { host: "github.com", ...pull.repo }, number: pull.number },
      baseRef: "main",
    }),
    path: `/code/atlas.worktrees/.review/pr-${pull.number}`,
    state: "ready",
    blocked: null,
    head: "head1",
    mergeBase: "base1",
    latestHead: "head1",
    latestBase: "base1",
    reviewedHead: null,
    reviewedMergeBase: null,
    openedAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...patch,
  });

export const blockedBy = (
  during: "fetch" | "update" | "remove",
  blocker: ReviewCheckoutBlocker
): Partial<ConstructorParameters<typeof ReviewCheckout>[0]> => ({
  state: "blocked",
  blocked: new ReviewCheckoutBlock({ during, blocker }),
});

export const dirty = (paths: ReadonlyArray<string>): ReviewCheckoutBlocker =>
  ReviewCheckoutBlocker.cases.Dirty.make({ paths });

export const modelWith = (...checkouts: ReadonlyArray<ReviewCheckout>): HostModel => ({
  ...emptyHostModel,
  reviewCheckouts: new Map(checkouts.map((c) => [c.id, c])),
});

export const hostOf = (
  key: string,
  label: string,
  state: HostView["status"]["state"] = "connected"
): HostView => {
  const view = hostView(key, state);

  return {
    ...view,
    label,
    status: {
      ...view.status,
      host: new HostInfo({
        hostId: HostId.make(key),
        hostname: key,
        platform: "linux-arm64",
        daemonVersion: "0.1.0",
        homeDir: `/home/${key}`,
        startedAt: "2026-10-01T00:00:00.000Z",
      }),
    },
  };
};

/** The PR list's row for the pull request, holding the Workspaces with its repository. */
export const withPlaces = (pull: OpenPull, ...hostKeys: ReadonlyArray<string>) => {
  const workspaces = hostKeys.map((hostKey) => ({ hostKey, workspaceId: "w1" }));

  pullsStore.setState({ list: pullList([pullRow({ number: pull.number, workspaces })]) });
};

/** The pull request's detail, loaded as the Review loads it. */
export const loadDetail = (pull: OpenPull, bridge: FakeBridge) => {
  bridge.answerOk("github.pull.detail", pullDetail({ id: pull.pullId ?? "", number: pull.number }));

  return act(() => refreshPullDetail(pull));
};

/** A run going in the checkout: its tab in the Workspace's drawer holds a live process. */
export const liveRun = (hostKey: string, checkout: ReviewCheckout, command: string) =>
  drawers.setState({
    [drawerKey(hostKey, checkout.workspaceId)]: {
      open: false,
      height: 280,
      active: null,
      tabs: [
        {
          key: runTabKey({ checkout }),
          title: command,
          cwd: checkout.path,
          argv: null,
          sessionId: null,
          terminalId: "t-run",
          status: { kind: "live" },
        },
      ],
    },
  });

export const mount = async (app: AppStore, node: ReactNode) => {
  const value = {
    connection: {
      store: app,
      openSession: () => () => undefined,
      setDensity: () => undefined,
      setAppearance: () => undefined,
    },
    navigation: createNavigation({ app, storage: null }),
    commands: createCommandRegistry({ platform: "mac" }),
  };

  const view = render(<AppProvider value={value}>{node}</AppProvider>);

  // The run command and the comparison answer after the first render.
  await act(async () => undefined);

  return view;
};

export const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

export const click = async (testId: string) => {
  fireEvent.click(screen.getByTestId(testId));
  await settle();
};
