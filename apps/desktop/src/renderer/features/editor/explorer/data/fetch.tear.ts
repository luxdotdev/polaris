/**
 * The explorer's git facts under interleavings (04-7): refreshes from file ticks, writes that
 * move the index, root switches and refusals, with each git.status answered in any order.
 */
import "../../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { FileEntry } from "@polaris/protocol";
import type { RequestOutput } from "../../../../../shared/api.ts";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { forgetToplevels, refreshGit } from "./fetch.ts";
import { explorerOf, resetExplorers } from "./store.ts";

const HOST = "tear-host";

const KEY = `${HOST}\u0000w`;

const ROOTS = ["/code/repo", "/code/repo.worktrees/feature"] as const;

interface Held {
  /** The read's place in asking order: only the newest asked lands. */
  readonly seq: number;
  readonly root: string;
  readonly answer: (refuse: boolean) => void;
}

/** What the explorer should show: the facts the newest landed reads left, and whether one failed. */
interface Landed {
  readonly root: string | null;
  readonly branch: string | null;
  readonly failed: boolean;
}

interface App {
  root: (typeof ROOTS)[number];
  /** Bumped by each write to the index; a status reads the version current when it was asked. */
  version: number;
  /** refreshGit calls made, and git.status reads they asked. */
  refreshes: number;
  asked: number;
  landed: Landed;
  readonly held: Array<Held>;
}

type Act =
  | { readonly op: "tick" }
  | { readonly op: "write" }
  | { readonly op: "switch" }
  | { readonly op: "answer"; readonly at: number; readonly refuse: boolean };

interface Snap {
  readonly held: number;
  readonly refreshes: number;
  readonly asked: number;
  readonly expected: Landed;
  readonly shown: string | null;
  readonly failure: string | null;
}

/** A read that lands: a good one replaces the facts; a refused one keeps them only for its root. */
const land = (before: Landed, root: string, branch: string | null): Landed => {
  if (branch !== null) return { root, branch, failed: false };

  return before.root === root
    ? { ...before, failed: true }
    : { root: null, branch: null, failed: true };
};

const branchOf = (root: string, version: number) => `${root}@${version}`;

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const explorer = host<App, Act, null, Snap>({
  async open() {
    resetExplorers();
    forgetToplevels();

    const app: App = {
      root: ROOTS[0],
      version: 0,
      refreshes: 0,
      asked: 0,
      landed: { root: null, branch: null, failed: false },
      held: [],
    };

    const bridge = installFakeBridge();

    bridge.answerOk(
      "files.stat",
      new FileEntry({
        name: ".git",
        path: "/code/repo/.git",
        kind: "directory",
        size: 0,
        modifiedAt: "",
      })
    );
    bridge.answer("git.status", ({ cwd }) => {
      const value: RequestOutput<"git.status"> = {
        branch: branchOf(cwd, app.version),
        head: "abc",
        ahead: 0,
        behind: 0,
        entries: [],
      };

      const seq = ++app.asked;

      return new Promise((resolve) =>
        app.held.push({
          seq,
          root: cwd,
          answer: (refuse) => {
            if (seq === app.asked) app.landed = land(app.landed, cwd, refuse ? null : value.branch);

            resolve(
              refuse
                ? { ok: false, error: { code: "GitError", message: "index.lock exists" } }
                : { ok: true, value }
            );
          },
        })
      );
    });

    return app;
  },
  async act(app, a) {
    if (a.op === "answer") app.held.splice(a.at, 1)[0]?.answer(a.refuse);
    else {
      if (a.op === "write") app.version += 1;

      if (a.op === "switch") app.root = app.root === ROOTS[0] ? ROOTS[1] : ROOTS[0];
      app.refreshes += 1;
      void refreshGit(KEY, HOST, app.root);
    }

    await flush();

    return null;
  },
  observe(app) {
    const { git, gitFailure } = explorerOf(KEY);

    return {
      held: app.held.length,
      refreshes: app.refreshes,
      asked: app.asked,
      expected: app.landed,
      shown: git === null || git === "none" ? null : git.branch,
      failure: gitFailure,
    };
  },
  async close(app) {
    for (const held of app.held.splice(0)) held.answer(false);
    await flush();
    standInBridge(null);
    resetExplorers();
    forgetToplevels();
  },
});

export default test<Act, null, { explorer: typeof explorer }>({
  id: "explorer-git-facts",
  maxSteps: 12,
  hosts: { explorer },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "tick" }, 2),
      choice<Act>({ op: "write" }, 2),
      choice<Act>({ op: "switch" }),
    ];

    for (let at = 0; at < w.snapshots.explorer.held; at++) {
      out.push(choice<Act>({ op: "answer", at, refuse: false }, 3));
      out.push(choice<Act>({ op: "answer", at, refuse: true }));
    }

    return out;
  },
  act(w, a) {
    w.hosts.explorer.send(a);
  },
  check(w) {
    const s = w.snapshots.explorer;

    expect(s.asked, "each-refresh-reads-git").toEqual(s.refreshes);
    // The facts are what the newest landed read left: a refusal keeps only its own root's.
    expect(s.shown, "the-facts-are-the-newest-read").toEqual(s.expected.branch);
    expect(s.failure !== null, "a-failed-read-says-so").toEqual(s.expected.failed);
  },
});
