/**
 * The explorer's git facts under interleavings (04-7): refreshes from file ticks, writes that
 * move the index, and root switches, with each git.status answered in any order.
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

interface App {
  root: (typeof ROOTS)[number];
  /** Bumped by each write to the index; a status reads the version current when it was asked. */
  version: number;
  readonly held: Array<() => void>;
}

type Act =
  | { readonly op: "tick" }
  | { readonly op: "write" }
  | { readonly op: "switch" }
  | { readonly op: "answer"; readonly at: number };

interface Snap {
  readonly held: number;
  readonly expected: string;
  readonly shown: string | null;
}

const branchOf = (root: string, version: number) => `${root}@${version}`;

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const explorer = host<App, Act, null, Snap>({
  async open() {
    resetExplorers();
    forgetToplevels();
    const app: App = { root: ROOTS[0], version: 0, held: [] };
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

      return new Promise((resolve) => app.held.push(() => resolve({ ok: true, value })));
    });

    return app;
  },
  async act(app, a) {
    if (a.op === "answer") app.held.splice(a.at, 1)[0]?.();
    else {
      if (a.op === "write") app.version += 1;

      if (a.op === "switch") app.root = app.root === ROOTS[0] ? ROOTS[1] : ROOTS[0];
      void refreshGit(KEY, HOST, app.root);
    }

    await flush();

    return null;
  },
  observe(app) {
    const { git } = explorerOf(KEY);

    return {
      held: app.held.length,
      expected: branchOf(app.root, app.version),
      shown: git === null || git === "none" ? null : git.branch,
    };
  },
  async close(app) {
    for (const answer of app.held.splice(0)) answer();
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

    for (let at = 0; at < w.snapshots.explorer.held; at++)
      out.push(choice<Act>({ op: "answer", at }, 3));

    return out;
  },
  act(w, a) {
    w.hosts.explorer.send(a);
  },
  check(w) {
    const s = w.snapshots.explorer;

    // Once every status asked is answered, the facts are the shown root's, as of its last write.
    if (s.held === 0 && s.shown !== null)
      expect(s.shown, "the-facts-are-the-newest-read").toEqual(s.expected);
  },
});
