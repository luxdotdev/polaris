/**
 * Live changes under a session's cwd or a Workspace, as a tick that bumps once per burst:
 * the files (`files.watch`) and git's own state (`git.watch`: staging, commits, checkouts,
 * from any terminal or agent). Output, the rail and the explorer refetch on it.
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { useApp, useConnection } from "../../../shell/hooks.ts";
import type { AppState, AppStore } from "../../../store/store.ts";
import { feedRefused, polaris } from "../../bridge.ts";
import { workspacePathMissing } from "../workspacePresence.ts";

/** A burst of writes (a formatter, a checkout) becomes one refetch. */
export const SETTLE_MS = 250;

/** A remount (rail ↔ panel) keeps the feed instead of reopening it. */
const LINGER_MS = 2000;

interface Watch {
  users: number;
  /** The connection the feed is on; a newer one reopens it. */
  epoch: number;
  /** The Host announces `git.watch`; older Daemons have only the files feed. */
  git: boolean;
  missing: boolean;
  readonly offPresence: () => void;
  close: (() => void) | null;
  closeGit: (() => void) | null;
  settle: ReturnType<typeof setTimeout> | null;
  retry: ReturnType<typeof setTimeout> | null;
  /** Failed opens and checks in a row, for the retry's backoff. */
  attempt: number;
  /** Moves when the feeds stop, so a check still in flight is dropped. */
  turn: number;
  linger: ReturnType<typeof setTimeout> | null;
}

/**
 * Git's own writes don't count here: `git status` refreshes the index and diffs
 * write objects, so counting them would refetch forever (`git.watch` covers git's
 * state). HEAD's reflog moves on commits and checkouts, for Daemons without it.
 */
export const counts = (path: string) =>
  !(path.includes("/.git/") || path.startsWith(".git/")) || path.endsWith(".git/logs/HEAD");

/** 0.5 s, doubling, at most 30 s: quick for a new Worktree, rare for a deleted one. */
export const retryDelay = (attempt: number) => Math.min(30_000, 500 * 2 ** attempt);

const ticks = createStore<Readonly<Record<string, number>>>(() => ({}));

const watches = new Map<string, Watch>();

const watchKey = (hostKey: string, root: string) => `${hostKey}\u0000${root}`;

const bump = (key: string) => ticks.setState((t) => ({ ...t, [key]: (t[key] ?? 0) + 1 }));

const schedule = (key: string, watch: Watch) => {
  watch.settle ??= setTimeout(() => {
    watch.settle = null;
    bump(key);
  }, SETTLE_MS);
};

/** Detach both feeds before closing them; a queued callback may still be delivered. */
const stopFeeds = (watch: Watch) => {
  const close = watch.close;
  const closeGit = watch.closeGit;
  watch.close = null;
  watch.closeGit = null;
  watch.turn++;

  if (watch.settle !== null) clearTimeout(watch.settle);

  if (watch.retry !== null) clearTimeout(watch.retry);
  watch.settle = null;
  watch.retry = null;
  close?.();
  closeGit?.();
};

/** Git's feed ends quietly outside a repository; the files feed's reopen reopens it too. */
const openGit = (key: string, watch: Watch, hostKey: string, root: string) => {
  if (!watch.git) return;

  const close = polaris().subscribe(
    "git.watch",
    { hostKey, cwd: root },
    {
      items: () => {
        if (watch.closeGit === close) schedule(key, watch);
      },
      end: () => {
        if (watch.closeGit === close) watch.closeGit = null;
      },
    }
  );

  watch.closeGit = close;
};

/**
 * Reopens once `root` is a folder again. Every open bumps the tick and refetches, so a
 * missing one is only asked for with `files.stat` (ENG-1331).
 */
const retryLater = (key: string, watch: Watch, hostKey: string, root: string) => {
  watch.retry = setTimeout(() => {
    watch.retry = null;

    if (watch.missing || watch.users === 0 || watch.close !== null) return;
    watch.attempt++;
    const turn = watch.turn;

    void polaris()
      .request("files.stat", { hostKey, path: root })
      .then((result) => {
        if (watch.turn !== turn || watch.close !== null) return;

        // A Client that may not stat can't tell: it reopens, as the feed itself may be allowed.
        if (result.ok ? result.value.kind === "directory" : feedRefused(result.error))
          open(key, watch, hostKey, root);
        else retryLater(key, watch, hostKey, root);
      });
  }, retryDelay(watch.attempt));
};

const open = (key: string, watch: Watch, hostKey: string, root: string) => {
  stopFeeds(watch);
  openGit(key, watch, hostKey, root);

  const close = polaris().subscribe(
    "files.watch",
    { hostKey, root },
    {
      items: (batches) => {
        if (watch.close !== close) return;
        watch.attempt = 0;

        if (batches.some((batch) => batch.some((change) => counts(change.path))))
          schedule(key, watch);
      },
      // Ending with its connection, the epoch effect below reopens it. An error
      // (the Worktree isn't there, or not yet) retries.
      end: (error) => {
        if (watch.close !== close) return;
        watch.close = null;

        if (error === null || feedRefused(error) || watch.users === 0) return;
        retryLater(key, watch, hostKey, root);
      },
    }
  );

  watch.close = close;
  // Whatever changed while nobody watched shows now.
  bump(key);
};

const release = (key: string, watch: Watch) => {
  watches.delete(key);
  watch.offPresence();

  if (watch.linger !== null) clearTimeout(watch.linger);
  stopFeeds(watch);
};

const watchEpoch = (state: AppState, hostKey: string) => {
  const status = state.hosts.find((h) => h.key === hostKey)?.status;

  return status?.state === "connected" && status.capabilities.includes("files.watch")
    ? status.epoch
    : null;
};

const makeWatch = (app: AppStore, hostKey: string, root: string, epoch: number, git: boolean) => {
  const key = watchKey(hostKey, root);
  const workspaces = (state: AppState) => state.hostModels[hostKey]?.workspaces;

  const watch: Watch = {
    users: 0,
    epoch,
    git,
    missing: workspacePathMissing(app.getState(), hostKey, root),
    offPresence: app.subscribe((state, previous) => {
      if (workspaces(state) === workspaces(previous)) return;
      const missing = workspacePathMissing(state, hostKey, root);

      if (watch.missing === missing) return;
      watch.missing = missing;

      if (missing) stopFeeds(watch);
      else if (watch.users > 0 && watchEpoch(state, hostKey) === watch.epoch)
        open(key, watch, hostKey, root);
    }),
    close: null,
    closeGit: null,
    settle: null,
    retry: null,
    attempt: 0,
    turn: 0,
    linger: null,
  };

  return watch;
};

/** Holds the feeds for `root` while the returned release is uncalled; shared across users. */
export const acquireWatch = (
  app: AppStore,
  hostKey: string,
  root: string,
  epoch: number,
  git: boolean
) => {
  const key = watchKey(hostKey, root);
  const watch = watches.get(key) ?? makeWatch(app, hostKey, root, epoch, git);

  watches.set(key, watch);
  watch.users++;

  if (watch.linger !== null) clearTimeout(watch.linger);
  watch.linger = null;

  const reopen = watch.close === null || watch.epoch !== epoch || watch.git !== git;
  watch.epoch = epoch;
  watch.git = git;

  if (!watch.missing && reopen) open(key, watch, hostKey, root);

  return () => {
    watch.users--;

    if (watch.users > 0) return;

    if (watch.missing) {
      release(key, watch);

      return;
    }

    watch.linger = setTimeout(() => {
      if (watch.users === 0) release(key, watch);
    }, LINGER_MS);
  };
};

/** The tick `useFilesTick` returns, outside React. */
export const filesTick = (hostKey: string, root: string) =>
  ticks.getState()[watchKey(hostKey, root)] ?? 0;

const useGitWatch = (hostKey: string) =>
  useApp(
    (s) =>
      s.hosts.find((h) => h.key === hostKey)?.status.capabilities.includes("git.watch") === true
  );

/** Bumps on changes under `root`; keeps its last tick while the Workspace is missing. */
export const useFilesTick = (hostKey: string, root: string | null): number => {
  const app = useConnection().store;
  const epoch = useApp((s) => watchEpoch(s, hostKey));
  const git = useGitWatch(hostKey);
  const key = root === null ? "" : watchKey(hostKey, root);

  useEffect(() => {
    if (root === null || root === "" || epoch === null) return undefined;

    return acquireWatch(app, hostKey, root, epoch, git);
  }, [app, hostKey, root, epoch, git]);

  return useStore(ticks, (t) => t[key] ?? 0);
};
