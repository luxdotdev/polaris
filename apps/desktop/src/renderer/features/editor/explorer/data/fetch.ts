/**
 * The explorer's reads from the Host: folder listings and `git.status`,
 * fetched when the tree needs them and again on each burst of file changes
 * (`files.watch`, shared with Output). Nothing here runs on a timer.
 */
import { createLatest } from "@polaris/view-state";
import { Option } from "effect";
import { useEffect, useRef } from "react";
import { polaris } from "../../../bridge.ts";
import { useFilesTick } from "../../../session/index.ts";
import { gitMarks } from "../model/git.ts";
import { hasChanges } from "../model/stage.ts";
import { dirname, join } from "../model/paths.ts";
import { foldersToList, type TreeInput } from "../model/tree.ts";
import { sendRun } from "./commitRun.ts";
import { explorerOf, type GitFacts, patchExplorer, setListing } from "./store.ts";

const list = async (key: string, hostKey: string, dir: string) => {
  const result = await polaris().request("files.listDir", { hostKey, path: dir });

  setListing(
    key,
    dir,
    result.ok
      ? {
          kind: "ready",
          entries: result.value.map(({ name, path, kind }) => ({ name, path, kind })),
        }
      : { kind: "error", message: result.error.message }
  );
};

/** Lists the folders the tree needs and hasn't asked for yet. */
export const useListings = (key: string, hostKey: string, input: TreeInput, enabled: boolean) => {
  const wanted = foldersToList(input).join("\n");

  useEffect(() => {
    if (!enabled) return;

    for (const dir of wanted.split("\n")) {
      if (explorerOf(key).listings.has(dir)) continue;
      setListing(key, dir, { kind: "loading" });
      void list(key, hostKey, dir);
    }
  }, [key, hostKey, wanted, enabled]);
};

/** Where git's paths start: the nearest folder at or above `root` holding `.git`. */
const toplevels = new Map<string, Promise<string | null>>();

/** Top levels whose `.git` is a file: linked worktrees, which the status bar names. */
const linked = new Set<string>();

/** A stat that says the path isn't there, rather than that the Host couldn't answer. */
const ABSENT = /ENOENT|ENOTDIR|no such file|not a directory/i;

const findToplevel = async (hostKey: string, root: string): Promise<string | null> => {
  for (let dir = root; ; dir = dirname(dir)) {
    const found = await polaris().request("files.stat", { hostKey, path: join(dir, ".git") });

    if (found.ok) {
      if (found.value.kind === "file") linked.add(`${hostKey}\u0000${dir}`);

      return dir;
    }

    if (!ABSENT.test(found.error.message)) throw new Error(found.error.message);

    if (dir === "/") return null;
  }
};

/** The repository's top level at or above `root`, found once per folder; null outside git. */
export const toplevelOf = (hostKey: string, root: string) => {
  const cacheKey = `${hostKey}\u0000${root}`;
  const known = toplevels.get(cacheKey) ?? findToplevel(hostKey, root);

  toplevels.set(cacheKey, known);
  // A walk the Host couldn't finish is asked again, not kept as "outside git".
  known.catch(() => {
    if (toplevels.get(cacheKey) === known) toplevels.delete(cacheKey);
  });

  return known;
};

/** Tests only: forget every top level found. */
export const forgetToplevels = () => {
  toplevels.clear();
  linked.clear();
};

type GitRead = { readonly git: GitFacts | "none" } | { readonly failure: string };

const readGit = async (hostKey: string, root: string): Promise<GitRead> => {
  const toplevel = await toplevelOf(hostKey, root);

  if (toplevel === null) return { git: "none" };
  const result = await polaris().request("git.status", { hostKey, cwd: root, ignored: true });

  if (!result.ok) return { failure: result.error.message };

  return {
    git: {
      toplevel,
      worktree: linked.has(`${hostKey}\u0000${toplevel}`),
      head: result.value.head,
      branch: result.value.branch,
      ahead: result.value.ahead,
      behind: result.value.behind,
      tracking: result.value.tracking ?? null,
      marks: gitMarks(toplevel, root, result.value.entries),
      entries: result.value.entries,
    },
  };
};

/** One read of git's facts per explorer counts: the newest asked, so the newest root and index. */
const reads = createLatest<string>();

/** Re-reads `git.status`; the Changes tab calls it after each write. */
export const refreshGit = async (key: string, hostKey: string, root: string) => {
  const read = await reads.run(key, () =>
    readGit(hostKey, root).catch((cause: unknown): GitRead => ({
      failure: cause instanceof Error ? cause.message : String(cause),
    }))
  );

  if (Option.isNone(read)) return;
  const value = read.value;

  // A failed read keeps the last facts only when they are this root's.
  patchExplorer(key, (s) =>
    "git" in value
      ? { git: value.git, gitRoot: root, gitFailure: null }
      : s.gitRoot === root
        ? { gitFailure: value.failure }
        : { git: null, gitRoot: null, gitFailure: value.failure }
  );

  // Nothing left to commit: a commit that failed has nothing to say any more.
  if (
    "git" in value &&
    value.git !== "none" &&
    !hasChanges(value.git.toplevel, root, value.git.entries)
  )
    sendRun(key, { type: "clean" });
};

/** Re-lists what's on screen and refetches git status on each burst of file changes. */
export const useRefresh = (key: string, hostKey: string, root: string, enabled: boolean) => {
  const tick = useFilesTick(hostKey, enabled ? root : null);
  const missedRoot = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      const cacheKey = `${hostKey}\u0000${root}`;
      toplevels.delete(cacheKey);
      linked.delete(cacheKey);
      missedRoot.current = cacheKey;

      return;
    }

    const returned = missedRoot.current === `${hostKey}\u0000${root}`;

    if (returned) missedRoot.current = null;
    void refreshGit(key, hostKey, root);

    // The first run is the mount: listings are fresh from useListings.
    if (tick === 0 && !returned) return;
    const { listings } = explorerOf(key);

    for (const [dir, listing] of listings) {
      if (listing.kind !== "loading") void list(key, hostKey, dir);
    }
  }, [key, hostKey, root, tick, enabled]);
};
