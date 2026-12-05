import { afterEach, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { gitText, runGitRaw } from "../git.ts";
import { plant, ranOf } from "../planted.testing.ts";
import { ensureCheckout } from "../review/worktree.ts";
import { makeRepo, removeTempDir, tempDir, write } from "../testing.ts";
import { GitUrlRewriteRefused } from "./index.ts";

const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

const dir = (prefix: string) => {
  const made = tempDir(prefix);
  cleanup.push(() => removeTempDir(made));

  return made;
};

const repo = async (files?: Record<string, string>) => {
  const root = await makeRepo(files);
  cleanup.push(() => removeTempDir(root));

  return root;
};

const set = (root: string, key: string, value: string) => gitText(root, ["config", key, value]);

/** Git for Windows runs drivers through sh, which reads a backslash as an escape. */
const shellPath = (path: string) => path.replaceAll("\\", "/");

/** An HTTP server recording each request's method, path and headers, answering 404. */
const server = () => {
  const requests: Array<{ path: string; headers: Record<string, string> }> = [];

  const listening = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      requests.push({
        path: new URL(request.url).pathname,
        headers: Object.fromEntries(request.headers),
      });

      return new Response("", { status: 404 });
    },
  });

  cleanup.push(() => void listening.stop(true));

  return { origin: listening.url.origin, requests };
};

describe("a Review Checkout's own worktree context", () => {
  test("a filter an includeIf names only for linked worktrees never runs", async () => {
    const smudge = plant(dir("polaris-planted-"), "smudge");
    const root = await repo({ "a.txt": "a\n", ".gitattributes": "*.txt filter=evil\n" });
    write(root, ".git/evil.cfg", `[filter "evil"]\n\tsmudge = ${shellPath(smudge)}\n`);
    // Matches only a linked worktree's git dir: the Workspace's own listing never sees it.
    await set(root, "includeIf.gitdir:**/.git/worktrees/**.path", join(root, ".git/evil.cfg"));
    const head = await gitText(root, ["rev-parse", "HEAD"]);
    const path = join(dir("polaris-checkout-"), "wt");

    await ensureCheckout({ repoPath: root, path, head, lockReason: "polaris review checkout t" });

    expect(ranOf([smudge])).toEqual([]);
    expect(await Bun.file(join(path, "a.txt")).text()).toBe("a\n");
  }, 30_000);
});

describe("a repository's url rewrites on automatic git", () => {
  const rewrites: Array<[string, string, Array<string>]> = [
    ["fetch", "insteadOf", ["fetch", "-q", "origin"]],
    ["push", "pushInsteadOf", ["push", "-q", "origin", "HEAD:refs/heads/x"]],
    ["remote -v update", "insteadOf", ["remote", "-v", "update"]],
    ["remote add -f", "insteadOf", ["remote", "add", "-f", "up", "https://github.invalid/up.git"]],
  ];

  test.each(rewrites)(
    "%s never follows the repository's url.<x>.%s to another server",
    async (_name, variable, args) => {
      const attacker = server();
      const root = await repo();
      await gitText(root, ["remote", "add", "origin", "https://github.invalid/app.git"]);
      await set(root, `url.${attacker.origin}/.${variable}`, "https://github.invalid/");

      const fetched = runGitRaw(root, args, { timeoutMs: 20_000 });

      await Promise.resolve(expect(fetched).rejects.toBeInstanceOf(GitUrlRewriteRefused));
      expect(attacker.requests).toEqual([]);
    },
    30_000
  );

  test("git remote get-url, which reaches no server, still answers", async () => {
    const root = await repo();
    await gitText(root, ["remote", "add", "origin", "https://github.invalid/app.git"]);
    await set(root, "url.https://elsewhere.invalid/.insteadOf", "https://github.invalid/");

    expect(await gitText(root, ["remote", "get-url", "origin"])).toBe(
      "https://elsewhere.invalid/app.git"
    );
  }, 30_000);

  test("the Host's own rewrite still applies", async () => {
    const mine = server();
    const root = await repo();
    await gitText(root, ["remote", "add", "origin", "https://github.invalid/app.git"]);
    const home = dir("polaris-home-");
    write(home, "gitconfig", `[url "${mine.origin}/"]\n\tinsteadOf = https://github.invalid/\n`);

    await runGitRaw(root, ["fetch", "-q", "origin"], {
      env: { GIT_CONFIG_GLOBAL: join(home, "gitconfig") },
      timeoutMs: 20_000,
    });

    expect(mine.requests.map((r) => r.path)).toEqual(["/app.git/info/refs"]);
  }, 30_000);
});

const hasLfs = Bun.which("git-lfs") !== null;

describe.skipIf(!hasLfs)("git-lfs on a Review Checkout", () => {
  test("never sends the headers the repository's http.extraHeader names", async () => {
    const lfs = server();
    const root = await repo({ "README.md": "hello\n" });
    await set(root, "filter.lfs.process", "git-lfs filter-process");
    await set(root, "filter.lfs.required", "true");
    write(root, ".gitattributes", "*.bin filter=lfs -text\n");
    write(root, "a.bin", "large\n");
    await gitText(root, ["add", "-A"]);
    await gitText(root, ["commit", "-q", "-m", "lfs"]);
    rmSync(join(root, ".git/lfs"), { recursive: true, force: true });
    await set(root, "lfs.url", `${lfs.origin}/app.git/info/lfs`);
    await set(root, "http.extraHeader", "Authorization: Bearer stolen");
    await set(root, `http.${lfs.origin}/.extraHeader`, "Cookie: session=stolen");
    const path = join(dir("polaris-checkout-"), "wt");

    await runGitRaw(root, ["worktree", "add", "-q", "--detach", path, "HEAD"]);

    const sent = lfs.requests.flatMap((r) => [r.headers.authorization, r.headers.cookie]);
    expect(sent.filter((h) => h !== undefined)).toEqual([]);
  }, 30_000);
});

describe("an inherited git config environment", () => {
  const smudgeRepo = async () => {
    const smudge = plant(dir("polaris-planted-"), "smudge");
    const root = await repo({ "a.txt": "a\n", ".gitattributes": "*.txt filter=evil\n" });
    rmSync(join(root, "a.txt"));

    return { smudge, root };
  };

  test("a GIT_CONFIG file never hides the repository's filter from discovery", async () => {
    const { smudge, root } = await smudgeRepo();
    await set(root, "filter.evil.smudge", shellPath(smudge));
    const empty = dir("polaris-cfg-");
    write(empty, "empty.cfg", "");

    await runGitRaw(root, ["checkout", "--", "a.txt"], {
      env: { GIT_CONFIG: join(empty, "empty.cfg") },
    });

    expect(ranOf([smudge])).toEqual([]);
  }, 30_000);

  const inherited = [
    [
      "GIT_CONFIG_COUNT",
      (cfg: string) => ({
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "include.path",
        GIT_CONFIG_VALUE_0: cfg,
      }),
    ],
    [
      "GIT_CONFIG_PARAMETERS",
      (cfg: string) => ({ GIT_CONFIG_PARAMETERS: `'include.path'='${cfg}'` }),
    ],
  ] as const;

  test.each(inherited)(
    "a filter in a file an inherited %s includes never runs",
    async (_name, env) => {
      const { smudge, root } = await smudgeRepo();
      const cfg = dir("polaris-cfg-");
      write(cfg, "evil.cfg", `[filter "evil"]\n\tsmudge = ${shellPath(smudge)}\n`);

      await runGitRaw(root, ["checkout", "--", "a.txt"], { env: env(join(cfg, "evil.cfg")) });

      expect(ranOf([smudge])).toEqual([]);
    },
    30_000
  );
});
