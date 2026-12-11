import { afterEach, describe, expect, test } from "bun:test";
import { FileEntry, GitStatusEntry } from "@polaris/protocol";
import type { RequestOutput } from "../../../../../shared/api.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { forgetCommitRuns, runOf, sendRun } from "./commitRun.ts";
import { forgetToplevels, refreshGit } from "./fetch.ts";
import { explorerOf, resetExplorers } from "./store.ts";

const HOST = "git-host";

const KEY = `${HOST}\u0000w`;

const ROOT = "/code/repo";

const dotGit = new FileEntry({
  name: ".git",
  path: `${ROOT}/.git`,
  kind: "directory",
  size: 0,
  modifiedAt: "",
});

const status = (
  branch: string,
  paths: ReadonlyArray<string> = []
): RequestOutput<"git.status"> => ({
  branch,
  head: "abc",
  ahead: 0,
  behind: 0,
  entries: paths.map(
    (path) => new GitStatusEntry({ path, origPath: null, index: " ", worktree: "M" })
  ),
});

const entry = (path: string, index: string, worktree: string) =>
  new GitStatusEntry({ path, origPath: null, index, worktree });

const facts = () => {
  const { git } = explorerOf(KEY);

  return git === null || git === "none" ? git : git.branch;
};

/** Answers each git.status in the order the test settles them, not the order they were asked. */
const heldStatus = (bridge: FakeBridge) => {
  const held: Array<(value: RequestOutput<"git.status">) => void> = [];

  bridge.answer(
    "git.status",
    () =>
      new Promise((resolve) => {
        held.push((value) => resolve({ ok: true, value }));
      })
  );

  return held;
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  forgetCommitRuns();
  standInBridge(null);
  resetExplorers();
  forgetToplevels();
});

describe("the explorer's git facts (04-7)", () => {
  test("a refused git.status keeps the last facts and says the read failed", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    bridge.answerOk("git.status", status("main"));
    await refreshGit(KEY, HOST, ROOT);

    bridge.refuse("git.status", { code: "GitError", message: "index.lock exists" });
    await refreshGit(KEY, HOST, ROOT);

    expect(facts()).toBe("main");
    expect(explorerOf(KEY).gitFailure).toBe("index.lock exists");
  });

  test("a first git.status refused is a failure, never 'not a repository'", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    bridge.refuse("git.status", { code: "NotConnected", message: "link dropped" });
    await refreshGit(KEY, HOST, ROOT);

    expect(facts()).toBeNull();
    expect(explorerOf(KEY).gitFailure).toBe("link dropped");
  });

  test("a .git stat that fails for another reason than absence is asked again next time", async () => {
    const bridge = installFakeBridge();
    bridge.refuse("files.stat", { code: "NotConnected", message: "link dropped" });
    bridge.answerOk("git.status", status("main"));
    await refreshGit(KEY, HOST, ROOT);

    expect(facts()).not.toBe("none");

    bridge.answerOk("files.stat", dotGit);
    await refreshGit(KEY, HOST, ROOT);

    expect(facts()).toBe("main");
  });

  test("outside a repository, every .git is absent: 'none'", async () => {
    const bridge = installFakeBridge();
    bridge.refuse("files.stat", {
      code: "FileError",
      message: "ENOENT: no such file or directory, stat '/code/repo/.git'",
    });
    await refreshGit(KEY, HOST, ROOT);

    expect(facts()).toBe("none");
  });

  test("an older status answered last never puts back what a newer one replaced", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    const held = heldStatus(bridge);

    const first = refreshGit(KEY, HOST, ROOT);
    await flush();
    const second = refreshGit(KEY, HOST, ROOT);
    await flush();

    held[1]?.(status("after-stage"));
    await second;
    held[0]?.(status("before-stage"));
    await first;

    expect(facts()).toBe("after-stage");
  });

  test("a status for the root shown before never lands on the new root", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    const held = heldStatus(bridge);

    const old = refreshGit(KEY, HOST, ROOT);
    await flush();
    const shown = refreshGit(KEY, HOST, `${ROOT}.worktrees/feature`);
    await flush();

    held[1]?.(status("feature"));
    await shown;
    held[0]?.(status("main"));
    await old;

    expect(facts()).toBe("feature");
  });

  test("a failed read for a new root forgets the old root's facts; one for the same root keeps them", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    bridge.answerOk("git.status", status("main"));
    await refreshGit(KEY, HOST, ROOT);

    bridge.refuse("git.status", { code: "GitError", message: "index.lock exists" });
    await refreshGit(KEY, HOST, ROOT);
    expect(facts()).toBe("main");

    await refreshGit(KEY, HOST, `${ROOT}.worktrees/feature`);

    expect(facts()).toBeNull();
    expect(explorerOf(KEY).gitFailure).toBe("index.lock exists");
  });
});

describe("a failed commit gives way when nothing is left to commit (04-8)", () => {
  const failedRun = () => {
    sendRun(KEY, { type: "start", attempt: 1, at: 0 });
    sendRun(KEY, { type: "failed", attempt: 1, exitCode: 1 });
  };

  test("entries git ignores, or outside the root, leave nothing to commit", async () => {
    const bridge = installFakeBridge();
    // The explorer shows `app/`, a folder inside the repository.
    bridge.answer("files.stat", async ({ path }) =>
      path === `${ROOT}/.git`
        ? { ok: true, value: dotGit }
        : {
            ok: false,
            error: { code: "FileError", message: `ENOENT: no such file, stat '${path}'` },
          }
    );
    failedRun();
    bridge.answerOk("git.status", {
      ...status("main"),
      entries: [entry("app/dist/", "!", "!"), entry("other/x.ts", " ", "M")],
    });

    await refreshGit(KEY, HOST, `${ROOT}/app`);

    expect(runOf(KEY).value).toBe("idle");
  });

  test("a change under the root keeps the failure", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    failedRun();
    bridge.answerOk("git.status", status("main", ["a.ts"]));

    await refreshGit(KEY, HOST, ROOT);

    expect(runOf(KEY).value).toBe("failed");
  });
});
