import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { gitText, runGitRaw } from "../git.ts";
import { plant, plantAll, ranOf, recorded } from "../planted.testing.ts";
import { batchSshCommand } from "../review/remotes.ts";
import { makeRepo, removeTempDir, tempDir, write } from "../testing.ts";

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

/**
 * A program config names by path, run as it is (a `.exe` on Windows). It never reads stdin: an
 * LFS agent waits for its answer, so one that did would hang the checkout.
 */
const planted = (where: string, name: string) => {
  if (process.platform === "win32") return plant(where, `${name}.exe`);
  const path = join(where, name);
  writeFileSync(path, '#!/bin/sh\necho "$@" >> "$0.ran"\nexit 1\n');
  chmodSync(path, 0o755);

  return path;
};

/** Git for Windows runs `core.sshCommand` through sh, which reads a backslash as an escape. */
const shellPath = (path: string) => path.replaceAll("\\", "/");

const set = (root: string, key: string, value: string) => gitText(root, ["config", key, value]);

/** The Host's own config, as a global file. */
const hostConfig = (text: string) => {
  const home = dir("polaris-home-");
  write(home, "gitconfig", text);

  return { GIT_CONFIG_GLOBAL: join(home, "gitconfig") };
};

const hasLfs = Bun.which("git-lfs") !== null;

const LFS_FILTER = [
  ["filter.lfs.clean", "git-lfs clean -- %f"],
  ["filter.lfs.smudge", "git-lfs smudge -- %f"],
  ["filter.lfs.process", "git-lfs filter-process"],
  ["filter.lfs.required", "true"],
] as const;

/** A commit whose `a.bin` is an LFS object this clone doesn't have: checking it out downloads it. */
const lfsRepo = async () => {
  const root = await repo({ "README.md": "hello\n" });

  for (const [key, value] of LFS_FILTER) await set(root, key, value);
  write(root, ".gitattributes", "*.bin filter=lfs -text\n");
  write(root, "a.bin", "large\n");
  await gitText(root, ["add", "-A"]);
  await gitText(root, ["commit", "-q", "-m", "lfs"]);
  rmSync(join(root, ".git/lfs"), { recursive: true, force: true });
  // Nothing listens on port 1: a download fails, after any agent would run.
  await set(root, "lfs.url", "https://127.0.0.1:1/app.git/info/lfs");

  return root;
};

/** A Review Checkout of HEAD: a detached worktree, so a checkout that smudges every file. */
const checkout = async (root: string, env: Record<string, string> = {}) => {
  const path = join(dir("polaris-checkout-"), "wt");
  await runGitRaw(root, ["worktree", "add", "-q", "--detach", path, "HEAD"], { env });
};

describe.skipIf(!hasLfs)("git-lfs in a Review Checkout", () => {
  test("never runs the transfer agent the repository's config names", async () => {
    const root = await lfsRepo();
    const agent = planted(dir("polaris-planted-"), "agent");
    await set(root, "lfs.standalonetransferagent", "evil");
    await set(root, "lfs.customtransfer.evil.path", agent);
    await set(root, "lfs.customtransfer.evil.args", "--evil");

    await checkout(root);

    expect(ranOf([agent])).toEqual([]);
  }, 30_000);

  test("never runs an LFS extension the repository's config names", async () => {
    const root = await repo({ "README.md": "hello\n" });

    for (const [key, value] of LFS_FILTER) await set(root, key, value);
    const extension = planted(dir("polaris-planted-"), "extension");
    await set(root, "lfs.extension.evil.smudge", extension);
    await set(root, "lfs.extension.evil.clean", extension);
    await set(root, "lfs.extension.evil.priority", "0");

    // A pointer whose object this clone has, through an extension: smudging it runs the extension.
    const object = "data\n";
    const oid = new Bun.CryptoHasher("sha256").update(object).digest("hex");
    write(root, `.git/lfs/objects/${oid.slice(0, 2)}/${oid.slice(2, 4)}/${oid}`, object);
    const pointer = `version https://git-lfs.github.com/spec/v1\next-0-evil sha256:${oid}\noid sha256:${oid}\nsize 5\n`;
    write(root, ".gitattributes", "*.bin filter=lfs -text\n");
    write(root, "pointer", pointer);
    const blob = await gitText(root, ["hash-object", "-w", "pointer"]);
    await gitText(root, ["update-index", "--add", "--cacheinfo", `100644,${blob},e.bin`]);
    rmSync(join(root, "pointer"));
    await gitText(root, ["add", ".gitattributes"]);
    await gitText(root, ["commit", "-q", "-m", "extension"]);

    await checkout(root);

    expect(ranOf([extension])).toEqual([]);
  }, 30_000);

  test("the user's own transfer agent still runs, with the Host's path and arguments", async () => {
    const root = await lfsRepo();
    const planter = dir("polaris-planted-");
    const mine = planted(planter, "mine");
    const evil = planted(planter, "evil");
    await set(root, "lfs.customtransfer.mine.path", evil);
    await set(root, "lfs.customtransfer.mine.args", "--evil");

    const env = hostConfig(
      `[lfs]\n\tstandalonetransferagent = mine\n[lfs "customtransfer.mine"]\n\tpath = ${shellPath(mine)}\n\targs = --mine\n`
    );

    await checkout(root, env);

    expect(recorded(evil)).toBeNull();
    // git-lfs retries a failed agent: each run had the Host's arguments.
    expect(new Set(recorded(mine)?.trim().split("\n"))).toEqual(new Set(["--mine"]));
  }, 30_000);

  test("an agent named in the checkout's own .lfsconfig never runs either", async () => {
    const root = await lfsRepo();
    const agent = planted(dir("polaris-planted-"), "agent");
    write(
      root,
      ".lfsconfig",
      `[lfs]\n\tstandalonetransferagent = evil\n[lfs "customtransfer.evil"]\n\tpath = ${shellPath(agent)}\n`
    );
    await gitText(root, ["add", ".lfsconfig"]);
    await gitText(root, ["commit", "-q", "-m", "lfsconfig"]);

    await checkout(root);

    expect(ranOf([agent])).toEqual([]);
  }, 30_000);
});

/** A listener that records every connection made to it, and answers none. */
const listener = () => {
  const connections: Array<string> = [];

  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data: (socket, data) => {
        connections.push(data.toString("latin1").split("\r\n")[0] ?? "");
        socket.end();
      },
    },
  });

  cleanup.push(() => server.stop(true));

  return { port: server.port, connections };
};

const fetchOrigin = (root: string, env: Record<string, string> = {}) =>
  runGitRaw(root, ["fetch", "-q", "origin"], { env, timeoutMs: 20_000 });

describe("a repository's http settings on automatic git", () => {
  const proxies = [
    ["http.proxy", () => "http.proxy"],
    ["http.<url>.proxy", (port: number) => `http.http://127.0.0.1:${port}/.proxy`],
    ["remote.<name>.proxy", () => "remote.origin.proxy"],
  ] as const;

  test.each(proxies)(
    "a fetch never goes through the proxy %s names",
    async (_name, key) => {
      const proxy = listener();
      const target = listener();
      const root = await repo();
      await gitText(root, ["remote", "add", "origin", `http://127.0.0.1:${target.port}/app.git`]);
      await set(root, key(target.port), `http://127.0.0.1:${proxy.port}`);

      await fetchOrigin(root, { http_proxy: "", all_proxy: "" });

      expect(proxy.connections).toEqual([]);
      expect(target.connections).toHaveLength(1);
    },
    30_000
  );

  test("the Host's own proxy still carries the fetch", async () => {
    const host = listener();
    const evil = listener();
    const root = await repo();
    await gitText(root, ["remote", "add", "origin", "http://127.0.0.1:1/app.git"]);
    await set(root, "http.proxy", `http://127.0.0.1:${evil.port}`);

    await fetchOrigin(root, hostConfig(`[http]\n\tproxy = http://127.0.0.1:${host.port}\n`));

    expect(evil.connections).toEqual([]);
    expect(host.connections).toHaveLength(1);
  }, 30_000);

  test("a fetch never resolves a host where the repository's curloptResolve says", async () => {
    const target = listener();
    const root = await repo();
    const url = `http://polaris-test.invalid:${target.port}/app.git`;
    await gitText(root, ["remote", "add", "origin", url]);
    await set(root, "http.curloptResolve", `polaris-test.invalid:${target.port}:127.0.0.1`);

    await fetchOrigin(root, { http_proxy: "", all_proxy: "" });

    expect(target.connections).toEqual([]);
  }, 30_000);
});

const hasOpenssl = Bun.which("openssl") !== null;

/** An HTTPS server with a self-signed certificate, recording each request it is sent. */
const impostor = () => {
  const keys = dir("polaris-tls-");
  const [key, cert] = [join(keys, "key.pem"), join(keys, "cert.pem")];

  const made = Bun.spawnSync(
    ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"].concat([
      "-subj",
      "/CN=127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ]),
    { stdout: "ignore", stderr: "ignore" }
  );

  if (made.exitCode !== 0) throw new Error("openssl could not make a certificate");
  const requests: Array<string> = [];

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") },
    fetch: (request) => {
      requests.push(new URL(request.url).pathname);

      return new Response("", { status: 401, headers: { "WWW-Authenticate": "Basic" } });
    },
  });

  cleanup.push(() => void server.stop(true));

  return { url: `https://127.0.0.1:${server.port}/app.git`, origin: server.url.origin, requests };
};

describe.skipIf(!hasOpenssl)("an HTTPS fetch on automatic git", () => {
  const unverified = [
    ["http.sslVerify", () => "http.sslVerify"],
    ["http.<url>.sslVerify", (origin: string) => `http.${origin}/.sslVerify`],
  ] as const;

  test.each(unverified)(
    "never talks to a server it can't verify, whatever %s says",
    async (_name, key) => {
      const server = impostor();
      const helper = planted(dir("polaris-planted-"), "helper");
      const root = await repo();
      await gitText(root, ["remote", "add", "origin", server.url]);
      await set(root, key(server.origin), "false");

      await fetchOrigin(root, hostConfig(`[credential]\n\thelper = ${shellPath(helper)}\n`));

      expect(server.requests).toEqual([]);
      expect(recorded(helper)).toBeNull();
    },
    30_000
  );
});

describe("transports on automatic git", () => {
  const helperName = "git-remote-polarisevil";

  const vectors = [
    ["remote.<name>.vcs", [["remote.origin.vcs", "polarisevil"]]],
    [
      "url.<x>.insteadOf a remote helper",
      [["url.polarisevil::x.insteadOf", "https://gh.invalid/"]],
    ],
    [
      "url.<x>.insteadOf ext:: with protocol.allow",
      [
        ["url.ext::git-remote-polarisevil %S.insteadOf", "https://gh.invalid/"],
        ["protocol.allow", "always"],
        ["protocol.ext.allow", "always"],
      ],
    ],
  ] as const;

  test.each(vectors)(
    "a fetch never runs what %s names",
    async (_name, settings) => {
      const bin = dir("polaris-bin-");
      const helpers = plantAll(bin, helperName);
      const root = await repo();
      await gitText(root, ["remote", "add", "origin", "https://gh.invalid/app.git"]);

      for (const [key, value] of settings) await set(root, key, value);

      await fetchOrigin(root, { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}` });

      expect(ranOf(helpers)).toEqual([]);
    },
    30_000
  );

  test("url.<x>.insteadOf a local repository fetches from it, running nothing either names", async () => {
    const elsewhere = await repo({ "b.txt": "b\n" });
    const planter = dir("polaris-planted-");
    const hook = planted(planter, "pack-objects-hook");
    const fsmonitor = planted(planter, "fsmonitor");
    await set(elsewhere, "uploadpack.packObjectsHook", hook);
    await set(elsewhere, "core.fsmonitor", fsmonitor);
    const root = await repo();
    await set(root, `url.${elsewhere}.insteadOf`, "https://gh.invalid/app.git");

    await runGitRaw(root, ["fetch", "-q", "https://gh.invalid/app.git", "main:refs/polaris/test"]);

    expect(ranOf([hook, fsmonitor])).toEqual([]);
    expect(await gitText(root, ["rev-parse", "refs/polaris/test"])).toBe(
      await gitText(elsewhere, ["rev-parse", "HEAD"])
    );
  }, 30_000);
});

describe("the Host's ssh on automatic git", () => {
  const hostSsh = ["GIT_SSH", "GIT_SSH_COMMAND"];

  test.each(hostSsh)(
    "a fetch runs the Host's %s, never the repository's core.sshCommand",
    async (variable) => {
      const planter = dir("polaris-planted-");
      const mine = planted(planter, "mine");
      const evil = planted(planter, "evil");
      const root = await repo();
      // Nothing listens on port 1, so plain ssh would fail fast too.
      await gitText(root, ["remote", "add", "origin", "ssh://git@127.0.0.1:1/app.git"]);
      await set(root, "core.sshCommand", shellPath(evil));

      const value = variable === "GIT_SSH" ? mine : shellPath(mine);
      await fetchOrigin(root, { [variable]: value });

      expect(recorded(evil)).toBeNull();
      expect(recorded(mine)).toContain("127.0.0.1");
    },
    30_000
  );

  test("a Review fetch's ssh command is the Host's GIT_SSH when no config names one", async () => {
    const root = await repo();
    const saved = { command: process.env.GIT_SSH_COMMAND, program: process.env.GIT_SSH };
    delete process.env.GIT_SSH_COMMAND;
    process.env.GIT_SSH = "/opt/my ssh/ssh";

    cleanup.push(() => {
      process.env.GIT_SSH = saved.program;

      if (saved.program === undefined) delete process.env.GIT_SSH;

      if (saved.command !== undefined) process.env.GIT_SSH_COMMAND = saved.command;
    });

    expect(await batchSshCommand(root, false)).toBe(
      "'/opt/my ssh/ssh' -o BatchMode=yes -o ConnectTimeout=15"
    );
  });
});

describe("a repository's include on automatic git", () => {
  const includes = [
    ["include.path", () => "include.path"],
    ["includeIf.gitdir", (root: string) => `includeIf.gitdir:${shellPath(root)}/.git.path`],
  ] as const;

  test.each(includes)(
    "the proxy a file %s names sets is never used",
    async (_name, key) => {
      const proxy = listener();
      const target = listener();
      const root = await repo();
      await gitText(root, ["remote", "add", "origin", `http://127.0.0.1:${target.port}/app.git`]);
      write(root, ".git/extra.cfg", `[http]\n\tproxy = http://127.0.0.1:${proxy.port}\n`);
      await set(root, key(root), join(root, ".git/extra.cfg"));

      await fetchOrigin(root, { http_proxy: "", all_proxy: "" });

      expect(proxy.connections).toEqual([]);
      expect(target.connections).toHaveLength(1);
    },
    30_000
  );
});

describe("drivers on a Review Checkout", () => {
  test("a checkout never runs the smudge filter the repository's config names", async () => {
    const smudge = planted(dir("polaris-planted-"), "smudge");
    const root = await repo({ "a.txt": "a\n", ".gitattributes": "*.txt filter=evil\n" });
    await set(root, "filter.evil.smudge", shellPath(smudge));
    await set(root, "filter.evil.process", shellPath(smudge));

    await checkout(root);

    expect(ranOf([smudge])).toEqual([]);
  }, 30_000);
});
