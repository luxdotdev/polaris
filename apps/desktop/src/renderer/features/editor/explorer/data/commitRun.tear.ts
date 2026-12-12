/**
 * The Commit box's run under interleavings (04-8): commits retried after one settles, and each
 * commit's feed answering, printing or ending in any order, late ones included.
 */
import "../../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { FileEntry, GitCommitItem, GitStatusEntry } from "@polaris/protocol";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { forgetCommitRuns, runOf } from "./commitRun.ts";
import { forgetToplevels } from "./fetch.ts";
import { commit } from "./git.ts";
import { resetExplorers } from "./store.ts";

const HOST = "tear-host";

const ROOT = "/code/repo";

const PLACE = { key: `${HOST}\u0000w`, hostKey: HOST, workspaceId: "w", root: ROOT };

type Say = "output" | "committed" | "failed" | "end";

type Settle = Exclude<Say, "output">;

type Act =
  | { readonly op: "commit" }
  | { readonly op: "say"; readonly feed: number; readonly say: Say };

interface App {
  readonly bridge: FakeBridge;
}

interface Snap {
  readonly run: string;
  /** How each feed opened so far first settled; null while it hasn't. */
  readonly settled: ReadonlyArray<Settle | null>;
}

const SAYS: ReadonlyArray<Say> = ["output", "committed", "failed", "end"];

const ITEMS = {
  output: GitCommitItem.cases.Output.make({ text: "lint\n" }),
  committed: GitCommitItem.cases.Committed.make({ head: "def" }),
  failed: GitCommitItem.cases.Failed.make({ exitCode: 1 }),
};

/** The run a commit's first settling word leaves; still running before it. */
const RUN_AFTER: Record<Settle, string> = {
  committed: "idle",
  failed: "failed",
  end: "failed",
};

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const feeds = (app: App) => app.bridge.feeds("git.commit");

/** What each feed has said that settles a commit, first one wins. */
const firstSettle = new WeakMap<object, Settle>();

const explorer = host<App, Act, null, Snap>({
  async open() {
    resetExplorers();
    forgetToplevels();
    forgetCommitRuns();
    const bridge = installFakeBridge();

    bridge.answerOk(
      "files.stat",
      new FileEntry({
        name: ".git",
        path: `${ROOT}/.git`,
        kind: "directory",
        size: 0,
        modifiedAt: "",
      })
    );
    // A change stays under the root, so a failed run never gives way to "No changes" here.
    bridge.answerOk("git.status", {
      branch: "main",
      head: "abc",
      ahead: 0,
      behind: 0,
      entries: [new GitStatusEntry({ path: "a.ts", origPath: null, index: "M", worktree: " " })],
    });

    return { bridge };
  },
  async act(app, a) {
    if (a.op === "commit") commit(PLACE, ROOT);
    else {
      const feed = feeds(app)[a.feed];

      if (feed !== undefined) {
        if (a.say !== "output" && !firstSettle.has(feed)) firstSettle.set(feed, a.say);

        if (a.say === "end") feed.listener.end?.(null);
        else feed.listener.items([ITEMS[a.say]]);
      }
    }

    await flush();

    return null;
  },
  observe(app) {
    return {
      run: String(runOf(PLACE.key).value),
      settled: feeds(app).map((feed) => firstSettle.get(feed) ?? null),
    };
  },
  async close() {
    await flush();
    standInBridge(null);
    resetExplorers();
    forgetToplevels();
    forgetCommitRuns();
  },
});

export default test<Act, null, { explorer: typeof explorer }>({
  id: "explorer-commit-run",
  maxSteps: 12,
  hosts: { explorer },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "commit" }, 2)];

    for (let feed = 0; feed < w.snapshots.explorer.settled.length; feed++)
      for (const say of SAYS) out.push(choice<Act>({ op: "say", feed, say }));

    return out;
  },
  act(w, a) {
    w.hosts.explorer.send(a);
  },
  check(w) {
    const { run, settled } = w.snapshots.explorer;
    const newest = settled.at(-1);

    // The run is the newest commit's: running until its own feed settles, then what that said.
    let expected = "idle";

    if (newest === null) expected = "running";
    else if (newest !== undefined) expected = RUN_AFTER[newest];

    expect(run, "the-run-is-the-newest-commits").toEqual(expected);
    // A commit opens a feed only when none is running.
    expect(settled.slice(0, -1).includes(null), "one-commit-at-a-time").toEqual(false);
  },
});
