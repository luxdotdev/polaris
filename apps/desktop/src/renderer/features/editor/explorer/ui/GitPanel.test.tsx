import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { GitCommitItem, GitStatusEntry } from "@polaris/protocol";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { drafts, setMessage } from "../data/draft.ts";
import { forgetCommitRuns } from "../data/git.ts";
import { forgetToplevels } from "../data/fetch.ts";
import { patchExplorer, resetExplorers } from "../data/store.ts";
import { dotGit, KEY, mount, status } from "./explorer.testing.tsx";

const entry = (path: string, index: string, worktree: string) =>
  new GitStatusEntry({ path, origPath: null, index, worktree });

const answer = (bridge: FakeBridge, entries: ReadonlyArray<GitStatusEntry>) =>
  bridge.answerOk("git.status", { ...status, entries });

/** A Changes tab with `staged.ts` staged and `loose.ts` changed, and a message typed. */
const changesTab = async () => {
  const bridge = installFakeBridge();
  bridge.answerOk("files.stat", dotGit);
  bridge.answerOk("files.listDir", []);
  answer(bridge, [entry("staged.ts", "M", " "), entry("loose.ts", " ", "M")]);
  patchExplorer(KEY, () => ({ view: "changes" }));
  setMessage(KEY, "Fix the thing");
  const explorer = mount(["git.write"]);

  await waitFor(() => expect(explorer.view.queryByTestId("commit-button")).not.toBeNull());

  const commit = () => {
    fireEvent.click(explorer.view.getByTestId("commit-button"));
    const feeds = bridge.feeds("git.commit");

    return feeds[feeds.length - 1];
  };

  return { bridge, explorer, commit };
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetExplorers();
  forgetToplevels();
  forgetCommitRuns();
  drafts.setState({}, true);
});

describe("the Commit box (04-8)", () => {
  test("a commit that failed gives way to 'No changes' once nothing is left to commit", async () => {
    const { bridge, explorer, commit } = await changesTab();
    const feed = commit();

    answer(bridge, []);
    act(() => feed?.listener.items([GitCommitItem.cases.Failed.make({ exitCode: 1 })]));

    await waitFor(() => expect(explorer.view.queryByTestId("changes-empty")).not.toBeNull());
    expect(explorer.view.getByTestId("changes-empty").textContent).toContain("No changes");
  });

  test("a failed commit gives way when only ignored files are left (one rule for 'has changes')", async () => {
    const { bridge, explorer, commit } = await changesTab();
    const feed = commit();

    answer(bridge, [entry("dist/", "!", "!")]);
    act(() => feed?.listener.items([GitCommitItem.cases.Failed.make({ exitCode: 1 })]));
    await waitFor(() => expect(explorer.view.queryByTestId("changes-empty")).not.toBeNull());

    answer(bridge, [entry("dist/", "!", "!"), entry("loose.ts", " ", "M")]);
    const { refreshGit } = await import("../data/fetch.ts");
    await act(() => refreshGit(KEY, "explorer-host", "/code/repo"));

    expect(explorer.view.queryByTestId("commit-box")).not.toBeNull();
    expect(explorer.view.queryByTestId("commit-failed")).toBeNull();
  });

  test("a settled commit's late end never fails the commit after it", async () => {
    const { explorer, commit } = await changesTab();
    const first = commit();
    act(() => first?.listener.items([GitCommitItem.cases.Failed.make({ exitCode: 1 })]));
    await waitFor(() => expect(explorer.view.queryByTestId("commit-failed")).not.toBeNull());

    const second = commit();
    act(() => first?.listener.end?.(null));

    expect(second).not.toBe(first);
    expect(explorer.view.getByTestId("commit-button").textContent).toContain("Committing");
    expect(explorer.view.queryByTestId("commit-running")).not.toBeNull();
  });

  test("a commit feed that ends with no answer stops 'Committing…' and says so", async () => {
    const { explorer, commit } = await changesTab();
    const feed = commit();

    act(() => feed?.listener.end?.(null));

    expect(explorer.view.getByTestId("commit-button").textContent).not.toContain("Committing");
    expect(explorer.view.getByTestId("commit-failed").textContent).toContain("closed the commit");
  });

  test("an open Discard closes when a commit starts", async () => {
    const { explorer, commit } = await changesTab();

    fireEvent.click(explorer.view.getAllByTestId("row-discard")[0]!);
    expect(explorer.view.queryByTestId("confirm-discard")).not.toBeNull();

    commit();

    await waitFor(() => expect(explorer.view.queryByTestId("confirm-discard")).toBeNull());
  });

  test("a Discard asked for a row a refresh removed doesn't reopen when the row comes back", async () => {
    const { bridge, explorer } = await changesTab();
    const { refreshGit } = await import("../data/fetch.ts");
    const root = "/code/repo";

    fireEvent.click(explorer.view.getAllByTestId("row-discard")[0]!);
    answer(bridge, [entry("staged.ts", "M", " ")]);
    await act(() => refreshGit(KEY, "explorer-host", root));
    answer(bridge, [entry("staged.ts", "M", " "), entry("loose.ts", " ", "M")]);
    await act(() => refreshGit(KEY, "explorer-host", root));

    expect(explorer.view.queryByTestId("confirm-discard")).toBeNull();
  });

  test("a commit failure and a write failure show one note, not two", async () => {
    const { explorer, commit } = await changesTab();

    drafts.setState((s) => ({
      [KEY]: {
        ...s[KEY]!,
        suggestion: { kind: "failed", reason: "unavailable", message: "no model" },
      },
    }));
    const feed = commit();
    act(() => feed?.listener.items([GitCommitItem.cases.Failed.make({ exitCode: 1 })]));

    expect(explorer.view.queryByTestId("commit-failed")).not.toBeNull();
    expect(explorer.view.queryByTestId("commit-write-failed")).toBeNull();
  });
});
