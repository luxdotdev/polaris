import { afterEach, describe, expect, test } from "bun:test";
import { FileEntry, GitStatusEntry } from "@polaris/protocol";
import type { RequestOutput } from "../../../../../shared/api.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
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
});
