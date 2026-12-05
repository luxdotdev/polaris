/**
 * Test helpers: a local "code host" (bare repositories with hand-made
 * `refs/pull/<n>/head`) and a user clone whose remotes look like GitHub URLs,
 * mapped to the local repositories with `url.<path>.insteadOf`. Not used at runtime.
 */
import { join } from "node:path";
import { RepoRef } from "@polaris/protocol";
import { gitText } from "../git.ts";
import { commitAll, tempDir, write } from "../testing.ts";

export const BASE_REPO = new RepoRef({ host: "github.com", owner: "acme", name: "app" });

export const BASE_URL = "https://github.com/acme/app.git";

export const FORK_URL = "https://github.com/someone/app.git";

export interface Forge {
  readonly root: string;
  /** The base repository on the code host. */
  readonly base: string;
  /** A contributor's fork of it. */
  readonly fork: string;
  /** The maintainers' working clone, which pushes `main`. */
  readonly upstream: string;
  /** Commits on `main`, oldest first. */
  readonly mainCommits: Array<string>;
}

/**
 * The fixture's own setup, as a person runs git: each automatic call after a config
 * change lists the config again, five gits apiece on Windows.
 */
const HOST = { config: "host" } as const;

const identity = async (repo: string) => {
  await gitText(repo, ["config", "user.name", "Test"], HOST);
  await gitText(repo, ["config", "user.email", "test@example.com"], HOST);
  await gitText(repo, ["config", "commit.gpgsign", "false"], HOST);
};

/** A base repository with three commits on `main`, and an empty fork. */
export const createForge = async (): Promise<Forge> => {
  const root = tempDir("polaris-forge-");
  const base = join(root, "base.git");
  const fork = join(root, "fork.git");
  await gitText(root, ["init", "-q", "--bare", "-b", "main", base], HOST);
  await gitText(root, ["init", "-q", "--bare", "-b", "main", fork], HOST);
  // GitHub serves any reachable commit by id; a shallow clone fetches its base commit that way.
  await gitText(base, ["config", "uploadpack.allowAnySHA1InWant", "true"], HOST);

  const upstream = join(root, "upstream");
  await gitText(root, ["init", "-q", "-b", "main", upstream], HOST);
  await identity(upstream);
  await gitText(upstream, ["remote", "add", "origin", base], HOST);
  write(upstream, "app.txt", lines(10));
  await commitAll(upstream, "initial");
  const mainCommits = [await gitText(upstream, ["rev-parse", "HEAD"])];

  for (const n of [1, 2]) {
    write(upstream, `main-${n}.txt`, `main ${n}\n`);
    mainCommits.push(await commitAll(upstream, `main ${n}`));
  }

  await gitText(upstream, ["push", "-q", "origin", "main"]);
  await gitText(upstream, ["push", "-q", fork, "main"]);

  return { root, base, fork, upstream, mainCommits };
};

/** `n` numbered lines, for edits a merge can tell apart. */
export const lines = (n: number, edit: Record<number, string> = {}): string =>
  `${Array.from({ length: n }, (_, i) => edit[i + 1] ?? `line ${i + 1}`).join("\n")}\n`;

/** Advance `main` on the code host by one commit. */
export const pushMain = async (forge: Forge, file: string, content: string): Promise<string> => {
  write(forge.upstream, file, content);
  const commit = await commitAll(forge.upstream, `main: ${file}`);
  await gitText(forge.upstream, ["push", "-q", "origin", "main"]);
  forge.mainCommits.push(commit);

  return commit;
};

/** Advance `main` by `count` commits, pushed once; returns the new tip. */
export const pushMainCommits = async (forge: Forge, prefix: string, count: number) => {
  for (let i = 0; i < count; i++) {
    write(forge.upstream, `${prefix}-${i}.txt`, `${i}\n`);
    forge.mainCommits.push(await commitAll(forge.upstream, `main: ${prefix} ${i}`));
  }

  await gitText(forge.upstream, ["push", "-q", "origin", "main"]);

  return forge.mainCommits.at(-1) ?? "";
};

/** A contributor's working copy, cloned from the base repository at `from`. */
export const contributor = async (forge: Forge, from: string): Promise<string> => {
  const dir = join(tempDir("polaris-author-"), "app");
  await gitText(forge.root, ["clone", "-q", forge.base, dir]);
  await identity(dir);
  await gitText(dir, ["checkout", "-q", "-B", "topic", from]);

  return dir;
};

/** What GitHub does when a PR's branch moves: point `refs/pull/<n>/head` at it (forced). */
export const publishPullRequest = async (
  forge: Forge,
  author: string,
  number: number,
  options: { readonly viaFork?: boolean } = {}
): Promise<string> => {
  const head = await gitText(author, ["rev-parse", "HEAD"]);

  if (options.viaFork) await gitText(author, ["push", "-q", "-f", forge.fork, "HEAD:topic"]);
  await gitText(author, ["push", "-q", "-f", forge.base, `HEAD:refs/pull/${number}/head`]);

  return head;
};

const ownGlobal = process.env.GIT_CONFIG_GLOBAL;

/** Puts back the global config `userClone` replaced: call it in the file's `afterAll`. */
export const forgetHostRewrites = () => {
  if (ownGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = ownGlobal;
};

/** git config reads `\\` and `"` as escapes, so a Windows path keeps its separators only escaped. */
const configQuoted = (text: string) => text.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

/** The Host's global config, which the latest forge's file is: Polaris refuses a repository's own rewrites. */
const hostRewrites = (forge: Forge, extra: Record<string, string> = {}) => {
  const path = join(forge.root, "host.gitconfig");
  const rewrites = { [BASE_URL]: forge.base, [FORK_URL]: forge.fork, ...extra };

  const text = Object.entries(rewrites)
    .map(([from, to]) => `[url "${configQuoted(to)}"]\n\tinsteadOf = "${configQuoted(from)}"\n`)
    .join("");

  write(forge.root, "host.gitconfig", text);
  process.env.GIT_CONFIG_GLOBAL = path;
};

/** Also maps `url` to the forge's base repository, in the Host's config. */
export const mapToBase = (forge: Forge, url: string) => hostRewrites(forge, { [url]: forge.base });

/**
 * The user's clone: `origin` is `remoteUrl` (the base repository by default)
 * as a GitHub URL; both GitHub URLs are mapped to the local repositories.
 */
export const userClone = async (
  forge: Forge,
  options: {
    readonly depth?: number;
    readonly remoteUrl?: string;
    /** A partial clone's `--filter`, e.g. `blob:none`. */
    readonly filter?: string;
  } = {}
): Promise<string> => {
  const dir = join(tempDir("polaris-user-"), "app");
  const depth = options.depth === undefined ? [] : ["--depth", String(options.depth)];
  const filter = options.filter === undefined ? [] : [`--filter=${options.filter}`];

  if (options.filter !== undefined) {
    await gitText(forge.base, ["config", "uploadpack.allowFilter", "true"], HOST);
  }

  // The user's own clone: its checkout fetches a partial clone's blobs lazily.
  await gitText(
    forge.root,
    ["clone", "-q", ...depth, ...filter, `file://${forge.base}`, dir],
    HOST
  );
  await identity(dir);
  hostRewrites(forge);
  await gitText(dir, ["remote", "set-url", "origin", options.remoteUrl ?? BASE_URL], HOST);

  return dir;
};
