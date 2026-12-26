/**
 * Every git worktree of a repository, wherever it lives on disk. git's own
 * registry (`git worktree list --porcelain`) is the source of truth; the
 * watcher only tells us when to re-read it.
 */
import { existsSync, type FSWatcher, watch as fsWatch, readdirSync, realpathSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Cause, Effect, Layer, Queue, Stream } from "effect";
import { ServiceError, type WorktreeInfo, WorktreeTracker } from "../services.ts";
import { GitOutputLost, gitText, HOOKS_OFF, runGitRaw } from "./git.ts";
import { finishingGit, interruptibleGit, underSignal } from "./interrupt.ts";

/** How long the registry must be quiet before it is re-read. */
export const WATCH_DEBOUNCE_MS = 150;

/** Safety net: re-read this often even without file-system events (fs events can be dropped). */
export const WATCH_POLL_MS = 30_000;

interface WorktreeRecord {
  path: string;
  head: string;
  branch: string | null;
  bare: boolean;
  lockReason: string | null;
  prunable: boolean;
}

/** One entry of git's registry, with git's own word on whether it is stale. */
export interface RegisteredWorktree {
  readonly info: WorktreeInfo;
  /** Git finds no worktree at its path and it isn't locked; an unmounted volume reads the same. */
  readonly prunable: boolean;
}

/** One `key value` field of a worktree record. */
const applyField = (record: WorktreeRecord, key: string, value: string) => {
  if (key === "HEAD") record.head = value;
  else if (key === "branch") record.branch = value.replace(/^refs\/heads\//, "");
  else if (key === "bare") record.bare = true;
  else if (key === "locked") record.lockReason = value;
  else if (key === "prunable") record.prunable = true;
};

const toInfo = (record: WorktreeRecord, isMain: boolean): WorktreeInfo => {
  const info: WorktreeInfo = {
    path: record.path,
    branch: record.branch,
    head: record.head,
    isMain,
  };

  if (record.lockReason === null) return info;

  return { ...info, lockReason: record.lockReason };
};

/** Parses `git worktree list --porcelain -z`. The first record is the main worktree. */
export const parseRegistry = (output: string): Array<RegisteredWorktree> => {
  const worktrees: Array<RegisteredWorktree> = [];
  let current: WorktreeRecord | null = null;

  const flush = () => {
    if (current !== null && !current.bare) {
      const info = toInfo(current, worktrees.length === 0);
      worktrees.push({ info, prunable: current.prunable });
    } else if (current?.bare) {
      // A bare main repository has no working tree; keep the "first is main" rule for the rest.
      worktrees.length = 0;
    }

    current = null;
  };

  for (const field of output.split("\0")) {
    if (field === "") {
      flush();
      continue;
    }

    const space = field.indexOf(" ");
    const key = space < 0 ? field : field.slice(0, space);
    const value = space < 0 ? "" : field.slice(space + 1);

    if (key === "worktree") {
      flush();
      current = {
        path: value,
        head: "",
        branch: null,
        bare: false,
        lockReason: null,
        prunable: false,
      };
    } else if (current !== null) {
      applyField(current, key, value);
    }
  }

  flush();

  return worktrees;
};

export const parseWorktreeList = (output: string): Array<WorktreeInfo> =>
  parseRegistry(output).map((entry) => entry.info);

export const listRegistry = async (repoPath: string): Promise<Array<RegisteredWorktree>> => {
  const listed = parseRegistry(await gitText(repoPath, ["worktree", "list", "--porcelain", "-z"]));

  // The main worktree is always listed: without it, every Worktree would read as removed.
  if (listed.length === 0) throw new GitOutputLost(["worktree list"]);

  // Git for Windows prints C:/forward/slashes; the Daemon's paths are native.
  return process.platform === "win32"
    ? listed.map(({ info, prunable }) => ({
        info: Object.assign({}, info, { path: resolve(info.path) }),
        prunable,
      }))
    : listed;
};

export const listWorktrees = async (repoPath: string): Promise<Array<WorktreeInfo>> =>
  (await listRegistry(repoPath)).map((entry) => entry.info);

/** `canonicalPath` that looks each path and ancestor up once; for one pass over many paths. */
export const pathCanonicalizer = () => {
  const seen = new Map<string, string>();

  const lookUp = (path: string): string => {
    try {
      // The native call also expands Windows 8.3 names (RUNNER~1), which git never prints.
      return realpathSync.native(path);
    } catch {
      // A deleted worktree: canonicalize its nearest existing ancestor (macOS /tmp is /private/tmp).
      const parent = dirname(path);

      return parent === path ? resolve(path) : join(canonical(parent), basename(path));
    }
  };

  const canonical = (path: string): string => {
    const found = seen.get(path) ?? lookUp(path);
    seen.set(path, found);

    return found;
  };

  return canonical;
};

/** `path` as the filesystem spells it, a missing one under its nearest existing ancestor. */
export const canonicalPath = (path: string): string => pathCanonicalizer()(path);

export const samePath = (a: string, b: string): boolean => canonicalPath(a) === canonicalPath(b);

/** A new branch Worktree, or (with `detach`) a detached one at a commit; its hooks never run. */
export type CreateWorktreeOptions =
  | {
      readonly repoPath: string;
      readonly path: string;
      readonly branch: string;
      readonly baseRef: string | null;
    }
  | {
      readonly repoPath: string;
      readonly path: string;
      /** The commit to check out with a detached HEAD; no branch is created. */
      readonly detach: string;
    };

const worktreeAddArgs = async (options: CreateWorktreeOptions): Promise<Array<string>> => {
  if ("detach" in options) {
    return ["worktree", "add", "--no-checkout", "--detach", options.path, options.detach];
  }

  const { repoPath, path, branch, baseRef } = options;

  const exists =
    (await runGitRaw(repoPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]))
      .code === 0;

  return exists
    ? // An existing branch is checked out as-is (git refuses if it is checked out elsewhere).
      ["worktree", "add", path, branch]
    : // After `--`, git reads the path and base ref as arguments, never as options.
      ["worktree", "add", "-b", branch, "--", path, ...(baseRef === null ? [] : [baseRef])];
};

const commonDir = (repoPath: string): Promise<string> =>
  gitText(repoPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);

/** Throws, in Polaris's words, when git on `os` can't take a worktree at `path`. */
export const checkWorktreePath = async (
  repoPath: string,
  path: string,
  os: string = process.platform
): Promise<void> => {
  if (os !== "win32") return;
  const { worktreeTooLong } = await import("./windowsPaths.ts");
  const refusal = worktreeTooLong(os, await commonDir(repoPath), resolve(repoPath, path));

  if (refusal !== null) throw new Error(refusal);
};

export const createWorktree = async (
  options: CreateWorktreeOptions,
  os: string = process.platform
): Promise<WorktreeInfo> => {
  const { repoPath, path } = options;
  await checkWorktreePath(repoPath, path, os);
  await mkdir(dirname(resolve(repoPath, path)), { recursive: true });
  // Never the repository's hooks; a session's own Worktree keeps the Host's other config (git-lfs).
  await gitText(repoPath, [...HOOKS_OFF, ...(await worktreeAddArgs(options))], {
    config: "detach" in options ? "safe" : "host",
  });

  // Checked out from inside: its config (an includeIf on its git dir) is listed where it applies.
  if ("detach" in options)
    await gitText(resolve(repoPath, path), [...HOOKS_OFF, "reset", "-q", "--hard"]);

  const created = (await listWorktrees(repoPath)).find((w) =>
    samePath(w.path, resolve(repoPath, path))
  );

  if (created === undefined) throw new Error(`worktree ${path} was not registered by git`);

  return created;
};

/** Deletes `branch` only if merged into the main worktree's HEAD; `-d` re-checks that itself. */
const deleteIfMerged = async (mainPath: string, branch: string): Promise<boolean> => {
  const merged =
    (await runGitRaw(mainPath, ["merge-base", "--is-ancestor", `refs/heads/${branch}`, "HEAD"]))
      .code === 0;

  return merged && (await runGitRaw(mainPath, ["branch", "-d", branch])).code === 0;
};

/**
 * The listed worktree at `path`, or null when it is already removed: gone from disk, and
 * no listed worktree on its `branch` (one would be it, moved or seen through a retargeted symlink).
 */
const findTarget = (
  worktrees: ReadonlyArray<WorktreeInfo>,
  repoPath: string,
  path: string,
  branch: string | null
): WorktreeInfo | null => {
  const absolute = resolve(repoPath, path);
  const target = worktrees.find((w) => samePath(w.path, absolute));

  if (target !== undefined) return target;
  const live = branch === null ? undefined : worktrees.find((w) => w.branch === branch);

  if (live !== undefined)
    throw new Error(`not a worktree of ${repoPath}: ${path} (${branch} is at ${live.path})`);

  // Without a branch, a missing path cannot be told apart from one a symlink now hides.
  if (branch === null || existsSync(absolute))
    throw new Error(`not a worktree of ${repoPath}: ${path}`);

  return null;
};

/**
 * Removes a worktree. Its branch is kept unless `deleteBranchIfMerged` and the
 * branch is merged into the main worktree's HEAD; an unmerged branch is never
 * deleted (`git branch -d`, never `-D`). A dirty worktree is not removed
 * (no `--force`): git's error is returned instead. `branch` is the one recorded for
 * it: a worktree already deleted and pruned counts as removed when no listed one has it.
 */
export const removeWorktree = async (options: {
  readonly repoPath: string;
  readonly path: string;
  readonly branch: string | null;
  readonly deleteBranchIfMerged: boolean;
}): Promise<{ readonly branchDeleted: boolean }> => {
  const { repoPath, path, branch, deleteBranchIfMerged } = options;
  const worktrees = await listWorktrees(repoPath);
  const target = findTarget(worktrees, repoPath, path, branch);
  const mainPath = worktrees.find((w) => w.isMain)?.path ?? repoPath;

  if (target?.isMain) throw new Error("the main worktree cannot be removed");

  if (target !== null) await gitText(mainPath, ["worktree", "remove", target.path]);
  const removedBranch = target === null ? branch : target.branch;

  if (!deleteBranchIfMerged || removedBranch === null) return { branchDeleted: false };

  return { branchDeleted: await deleteIfMerged(mainPath, removedBranch) };
};

const realOrNull = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

/**
 * Removes exactly the registry entry already checked (V-2): matched by git's own path string,
 * branch and HEAD; the path and every alias must resolve to it with no symlink on the way.
 * git is given the registry string, so it selects that entry and validates it points back.
 */
export const removeRegisteredWorktree = async (options: {
  readonly repoPath: string;
  /** The path exactly as `git worktree list` printed it. */
  readonly path: string;
  readonly branch: string | null;
  readonly head: string;
  /** Recorded paths (placement, Attempt) that must still resolve to `path`. */
  readonly aliases: ReadonlyArray<string>;
}): Promise<void> => {
  const worktrees = await listWorktrees(options.repoPath);
  const entry = worktrees.find((w) => w.path === options.path);
  const mainPath = worktrees.find((w) => w.isMain)?.path ?? options.repoPath;

  if (entry === undefined || entry.isMain || entry.lockReason !== undefined)
    throw new Error("the checked worktree is no longer registered as it was");

  if (entry.branch !== options.branch || entry.head !== options.head)
    throw new Error("the registered worktree's branch or HEAD changed");

  // realpath equal to git's own (already real) path: no component of it is a symlink.
  if (realOrNull(entry.path) !== entry.path)
    throw new Error("the worktree path now passes through a symlink");

  if (options.aliases.some((alias) => realOrNull(alias) !== entry.path))
    throw new Error("a recorded path no longer resolves to the checked worktree");

  await gitText(mainPath, ["worktree", "remove", entry.path]);
};

const toServiceError = (cause: unknown) =>
  new ServiceError({
    service: "WorktreeTracker",
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

const read = <A>(f: () => Promise<A>) => interruptibleGit({ try: f, catch: toServiceError });

/** `worktree add`/`remove` write the repository: an interrupt lets them finish first. */
const attempt = <A>(f: () => Promise<A>) => finishingGit({ try: f, catch: toServiceError });

export interface WatchWorktreesOptions {
  readonly platform?: NodeJS.Platform;
  /** Opens one watch; `fs.watch` by default (tests record the calls). */
  readonly open?: (path: string, recursive: boolean, changed: () => void) => FSWatcher;
}

const openWatch = (path: string, recursive: boolean, changed: () => void) =>
  fsWatch(path, { recursive }, changed);

/** The worktrees' own directories, where their HEAD, index and lock files change. */
const worktreeDirs = (worktreesDir: string): Array<string> => {
  try {
    return readdirSync(worktreesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(worktreesDir, entry.name));
  } catch {
    return [];
  }
};

/**
 * Emits the list at once, then again whenever it changes. Watches the common
 * git dir (for `worktrees/` appearing and the main HEAD) and `worktrees/`
 * (per-worktree HEAD, locks, removal), debounced, plus a slow poll. `worktrees/` is one
 * native tree watch on macOS and Windows; elsewhere it and each worktree's directory get a
 * shallow watch, never a native recursive one (`files/search/watch.ts`'s policy).
 */
export const watchWorktrees = (
  repoPath: string,
  options: WatchWorktreesOptions = {}
): Stream.Stream<ReadonlyArray<WorktreeInfo>, ServiceError> =>
  Stream.callback<ReadonlyArray<WorktreeInfo>, ServiceError>((queue) =>
    Effect.gen(function* () {
      const common = yield* read(() => commonDir(repoPath));
      const worktreesDir = join(common, "worktrees");
      let last = "";
      let timer: ReturnType<typeof setTimeout> | undefined;
      let running = false;
      let again = false;
      let closed = false;
      const listing = new AbortController();
      const watchers = new Map<string, FSWatcher>();
      // On Windows a watch on each worktree's directory would keep git from removing it.
      const recursive = ["darwin", "win32"].includes(options.platform ?? process.platform);
      const open = options.open ?? openWatch;

      const refresh = async () => {
        if (running) {
          again = true;

          return;
        }

        running = true;

        try {
          do {
            again = false;
            const list = await listWorktrees(repoPath);
            const key = JSON.stringify(list);

            if (key !== last && !closed) {
              last = key;
              Queue.offerUnsafe(queue, list);
            }
          } while (again && !closed);
        } catch (cause) {
          if (!closed) Queue.failCauseUnsafe(queue, Cause.fail(toServiceError(cause)));
        } finally {
          running = false;
        }
      };

      const schedule = () => {
        if (closed) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          armWorktreesDir();
          void underSignal(listing.signal, refresh);
        }, WATCH_DEBOUNCE_MS);
      };

      const arm = (path: string, deep: boolean) => {
        if (watchers.has(path) || !existsSync(path)) return;

        try {
          const release = () => {
            watcher.close();
            watchers.delete(path);
            schedule();
          };

          // Bun's recursive watch on Windows reports its own deleted root every 2 ms, forever,
          // which would keep the debounce from ever firing.
          const watcher = open(path, deep, () => (existsSync(path) ? schedule() : release()));
          watcher.on("error", release);
          watchers.set(path, watcher);
        } catch {
          // The directory vanished between the check and the watch; the poll covers it.
        }
      };

      const armWorktreesDir = () => {
        for (const [path, watcher] of watchers) {
          if (path !== common && !existsSync(path)) {
            watcher.close();
            watchers.delete(path);
          }
        }

        arm(worktreesDir, recursive);

        if (!recursive) for (const dir of worktreeDirs(worktreesDir)) arm(dir, false);
      };

      arm(common, false);
      armWorktreesDir();
      const poll = setInterval(schedule, WATCH_POLL_MS);

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          closed = true;
          listing.abort();
          clearTimeout(timer);
          clearInterval(poll);

          for (const watcher of watchers.values()) watcher.close();
          watchers.clear();
        })
      );
      yield* read(refresh);
    })
  );

export const WorktreeTrackerLive = Layer.succeed(
  WorktreeTracker,
  WorktreeTracker.of({
    list: (repoPath) => read(() => listWorktrees(repoPath)),
    watch: (repoPath) => watchWorktrees(repoPath),
    create: (options) => attempt(() => createWorktree(options)),
    remove: (options) => attempt(() => removeWorktree(options)).pipe(Effect.asVoid),
  })
);
