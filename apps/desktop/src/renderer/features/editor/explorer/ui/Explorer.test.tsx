import "../../../../test/dom.testing.ts";
import { cleanup, waitFor, act } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { GitStatusEntry } from "@polaris/protocol";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { forgetToplevels } from "../data/fetch.ts";
import { patchExplorer, resetExplorers } from "../data/store.ts";
import { dotGit, KEY, mount, repo, status } from "./explorer.testing.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetExplorers();
  forgetToplevels();
});

describe("the Changes tab's body (04-6)", () => {
  test("the commit panel stays, dimmed, while the Host reconnects", async () => {
    repo(installFakeBridge());
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount(["git.write"]);

    await waitFor(() => expect(explorer.view.queryByTestId("git-panel")).not.toBeNull());
    explorer.host("reconnecting");

    expect(explorer.view.queryByTestId("git-panel")).not.toBeNull();
    expect(explorer.view.queryByTestId("changes-list")).toBeNull();
  });

  test("before git's facts are read, the tab says so rather than showing nothing", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.listDir", []);
    bridge.answer("files.stat", () => new Promise(() => undefined));
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount(["git.write"]);

    await act(async () => {});

    expect(explorer.view.getByTestId("changes-empty").textContent).toBe("Reading changes…");
  });

  test("a repository whose status couldn't be read is never called 'not a git repository'", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    bridge.answerOk("files.listDir", []);
    bridge.refuse("git.status", { code: "GitError", message: "index.lock exists" });
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount([]);

    await waitFor(() =>
      expect(explorer.view.getByTestId("changes-empty").textContent).toContain("index.lock exists")
    );
    expect(explorer.view.getByTestId("changes-empty").textContent).not.toContain("isn't a git");
  });

  test("the Changes badge counts what the commit panel lists", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    bridge.answerOk("files.listDir", []);
    bridge.answerOk("git.status", {
      ...status,
      entries: [
        new GitStatusEntry({ path: "a.ts", origPath: null, index: "M", worktree: "M" }),
        new GitStatusEntry({ path: "b.ts", origPath: null, index: "?", worktree: "?" }),
      ],
    });
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount(["git.write"]);

    await waitFor(() => expect(explorer.view.queryByTestId("git-panel")).not.toBeNull());

    const listed = new Set(
      [
        ...explorer.view.queryAllByTestId("staged-row"),
        ...explorer.view.queryAllByTestId("unstaged-row"),
      ].map((row) => row.getAttribute("data-path"))
    );

    expect(explorer.view.getByRole("radio", { name: /^Changes/ }).textContent).toBe(
      `Changes${listed.size}`
    );
  });
});
