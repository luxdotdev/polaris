import { describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, sep } from "node:path";
import { Effect, Fiber } from "effect";
import { gitText } from "../git/git.ts";
import { plant, plantedNames, recorded } from "../git/planted.testing.ts";
import { commitAll, HEAVY_GIT_MS, makeRepo, tempDir, write } from "../git/testing.ts";
import { repositoryEnv } from "../service/childEnv.ts";
import { decodeMergeResult, mergeFixture, mergeResult } from "./merge.testing.ts";
import { mergeClaim } from "./merge.ts";

/** A path as git config takes it unquoted: backslashes would be read as escapes. */
const slash = (path: string) => path.replaceAll("\\", "/");

/** A Lead repository on main and a worker branch `polaris/A` with one commit touching `path`. */
const setup = async (path = "work.txt", content = "worker\n") => {
  const root = await makeRepo({ "README.md": "hello\n", "shared.txt": "base\n" });
  await gitText(root, ["checkout", "-q", "-b", "polaris/A"]);
  write(root, path, content);
  const head = await commitAll(root, "worker");
  await gitText(root, ["checkout", "-q", "main"]);

  return { root, head, ...mergeFixture(head) };
};

const merge = (s: Awaited<ReturnType<typeof setup>>, head = s.head) =>
  mergeResult(s.root, s.attempt, s.graph, head);

const leadHead = (root: string) => gitText(root, ["rev-parse", "HEAD"]);

test(
  "Accept's merge makes a merge commit on a moved Lead branch without running the repository's hooks",
  async () => {
    const s = await setup();
    write(s.root, "lead.txt", "lead\n");
    const before = await commitAll(s.root, "lead moved on");
    const marker = join(s.root, "hook-ran");

    for (const hook of ["pre-merge-commit", "commit-msg", "post-merge"]) {
      write(s.root, `.git/hooks/${hook}`, `#!/bin/sh\ntouch "${marker}"\n`);
      chmodSync(join(s.root, `.git/hooks/${hook}`), 0o755);
    }

    await gitText(s.root, ["-c", "core.hooksPath=.git/hooks", "hook", "run", "pre-merge-commit"], {
      config: "host",
    });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    const result = await merge(s);
    const after = await leadHead(s.root);

    expect(result).toEqual({ ok: { merged: true, leadHead: after, findings: [] } });
    expect(after).not.toBe(before);
    expect(await gitText(s.root, ["rev-parse", "HEAD^1", "HEAD^2"])).toBe(`${before}\n${s.head}`);
    expect(await gitText(s.root, ["log", "-1", "--format=%s"])).toBe("Merge polaris/A (A)");
    expect(readFileSync(join(s.root, "work.txt"), "utf8")).toBe("worker\n");
    expect(existsSync(marker)).toBe(false);
  },
  HEAVY_GIT_MS
);

test(
  "Accept's merge commit credits the worker session's Teammates",
  async () => {
    const s = await setup();
    write(s.root, "lead.txt", "lead\n");
    await commitAll(s.root, "lead moved on");
    const ana = "Co-authored-by: Ana Lima <ana@work.example>";

    await Effect.runPromise(mergeClaim(s.graph, s.attempt, s.root, s.head, [ana]));

    expect(await gitText(s.root, ["log", "-1", "--format=%B"])).toBe(
      `Merge polaris/A (A)\n\n${ana}\n`
    );
  },
  HEAVY_GIT_MS
);

test(
  "Accept's merge refuses a dirty or detached Lead checkout and names the step, leaving it as it was",
  async () => {
    const s = await setup();
    const before = await leadHead(s.root);
    write(s.root, "README.md", "edited by the lead\n");

    const dirty = await merge(s);

    expect(dirty).toMatchObject({ error: { code: "E-LEAD-DIRTY" } });
    expect("error" in dirty && dirty.error.message).toContain("README.md");
    expect("error" in dirty && dirty.error.fix).toContain("Never stash, reset or discard them");
    expect(await leadHead(s.root)).toBe(before);
    expect(readFileSync(join(s.root, "README.md"), "utf8")).toBe("edited by the lead\n");

    await gitText(s.root, ["checkout", "-q", "--", "README.md"]);
    await gitText(s.root, ["checkout", "-q", "--detach"]);
    expect(await merge(s)).toMatchObject({ error: { code: "E-LEAD-DETACHED" } });
    expect(await leadHead(s.root)).toBe(before);
  },
  HEAVY_GIT_MS
);

test(
  "Accept's merge aborts a conflicting merge, names the files and the fix, and leaves the Lead clean",
  async () => {
    const s = await setup("shared.txt", "worker's line\n");
    write(s.root, "shared.txt", "lead's line\n");
    const before = await commitAll(s.root, "lead edits the same line");

    const result = await merge(s);

    expect(result).toMatchObject({ error: { code: "E-MERGE-CONFLICT" } });
    expect("error" in result && result.error.message).toContain("shared.txt");
    expect("error" in result && result.error.fix).toContain("mergeConflictBase main");
    expect(await leadHead(s.root)).toBe(before);
    expect(await gitText(s.root, ["status", "--porcelain"])).toBe("");
    expect(existsSync(join(s.root, ".git/MERGE_HEAD"))).toBe(false);
  },
  HEAVY_GIT_MS
);

describe("Accept's merge with commit.gpgSign", () => {
  const signing = () => {
    const markers = tempDir("polaris-sign-");
    const gitconfig = join(markers, "gitconfig");
    writeFileSync(gitconfig, "");

    return {
      markers,
      gitconfig,
      signer: (name: string, signs: boolean) => signer(markers, name, signs),
      ran: (name: string) => {
        const marker = join(markers, name);

        return existsSync(marker) ? readFileSync(marker, "utf8") : null;
      },
      hostConfig: (lines: string) => appendFileSync(gitconfig, `${lines}\n`),
    };
  };

  /** A signing program that records its arguments in `name`, then signs or fails. */
  const signer = (markers: string, name: string, signs: boolean) => {
    const path = join(markers, `${name}.sh`);

    const signature = signs
      ? 'printf -- "-----BEGIN PGP SIGNATURE-----\\nZmFrZQ==\\n-----END PGP SIGNATURE-----\\n"\n' +
        'echo "[GNUPG:] SIG_CREATED D 1 8 00 0 FAKE" >&2\n'
      : "exit 1\n";

    writeFileSync(
      path,
      `#!/bin/sh\necho "$@" >> "${join(markers, name)}"\ncat >/dev/null\n${signature}`
    );
    chmodSync(path, 0o755);

    return slash(path);
  };

  const signedMerge = async (
    s: Awaited<ReturnType<typeof setup>>,
    gitconfig: string,
    bin?: string
  ) => {
    const env = repositoryEnv(process.env, {
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
    });

    if (bin !== undefined) {
      const path = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
      env[path] = [bin, env[path]].filter(Boolean).join(delimiter);
    }

    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "merge.testing.ts"), s.root, s.head],
      {
        cwd: s.root,
        env,
        stdout: "pipe",
        stderr: "pipe",
        timeout: HEAVY_GIT_MS,
        killSignal: "SIGKILL",
      }
    );

    const [output, errors, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    if (exit !== 0) throw new Error(`Merge fixture exited ${exit}: ${errors}`);

    return decodeMergeResult(output);
  };

  /** The Lead moved on, so the merge makes a commit; then signing is asked for. */
  const diverged = async (repositorySigns: boolean) => {
    const s = await setup();
    write(s.root, "lead.txt", "lead\n");
    const before = await commitAll(s.root, "lead moved on");

    if (repositorySigns) await gitText(s.root, ["config", "commit.gpgsign", "true"]);
    else await gitText(s.root, ["config", "--unset", "commit.gpgsign"]);

    return { s, before };
  };

  const untouched = async (root: string, before: string) => {
    expect(await leadHead(root)).toBe(before);
    expect(await gitText(root, ["status", "--porcelain"])).toBe("");
    expect(existsSync(join(root, ".git/MERGE_HEAD"))).toBe(false);
  };

  test.each([
    ["with forward slashes", (path: string) => path],
    // Quoted with escaped backslashes, as `git config gpg.program C:\\…` writes it on Windows.
    ["natively quoted", (path: string) => JSON.stringify(path.replaceAll("/", sep))],
  ])(
    "signs the merge commit with the program (named %s) and key from the user's own git config",
    async (_, written) => {
      const { gitconfig, hostConfig, ran, signer } = signing();
      hostConfig(
        `[gpg]\n\tprogram = ${written(signer("host", true))}\n[user]\n\tsigningkey = HOSTKEY`
      );
      const { s, before } = await diverged(true);

      const result = await signedMerge(s, gitconfig);

      expect(result).toEqual({
        ok: { merged: true, leadHead: await leadHead(s.root), findings: [] },
      });
      expect(await gitText(s.root, ["rev-parse", "HEAD^1", "HEAD^2"])).toBe(`${before}\n${s.head}`);
      expect(await gitText(s.root, ["cat-file", "-p", "HEAD"])).toContain(
        "gpgsig -----BEGIN PGP SIGNATURE-----"
      );
      expect(ran("host")).toContain("-bsau HOSTKEY");
    },
    HEAVY_GIT_MS
  );

  test.skipIf(Bun.which("ssh-keygen") === null)(
    "signs with the user's ssh key when their global config asks for signing",
    async () => {
      const { gitconfig, hostConfig, markers } = signing();
      const key = join(markers, "key");
      const made = Bun.spawnSync(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key]);
      expect(made.exitCode).toBe(0);
      hostConfig(
        `[commit]\n\tgpgsign = true\n[gpg]\n\tformat = ssh\n[user]\n\tsigningkey = ${slash(key)}`
      );
      const { s } = await diverged(false);

      expect(await signedMerge(s, gitconfig)).toMatchObject({ ok: { merged: true } });
      expect(await gitText(s.root, ["cat-file", "-p", "HEAD"])).toContain(
        "gpgsig -----BEGIN SSH SIGNATURE-----"
      );
    },
    HEAVY_GIT_MS
  );

  test.each([
    ["the repository's own gpg.program", "[gpg]\n\tprogram = PROGRAM", null],
    ["a file the repository's config includes", "[include]\n\tpath = signing.inc", null],
    ["a relative program path, which git resolves in the repository", "", "bin/gpg"],
  ])(
    "never runs a signing program from %s, and refuses with the fix",
    async (_, local, hostProgram) => {
      const { gitconfig, hostConfig, ran, signer } = signing();
      hostConfig(`[gpg]\n\tprogram = ${hostProgram ?? signer("host", true)}`);
      const { s, before } = await diverged(true);
      const evil = signer("repository", true);
      write(s.root, "bin/gpg", readFileSync(evil, "utf8"));
      chmodSync(join(s.root, "bin/gpg"), 0o755);
      appendFileSync(join(s.root, ".git/info/exclude"), "bin/\n");
      write(s.root, ".git/signing.inc", `[gpg]\n\tprogram = ${evil}\n`);
      appendFileSync(join(s.root, ".git/config"), `${local.replace("PROGRAM", evil)}\n`);

      const result = await signedMerge(s, gitconfig);

      expect(result).toMatchObject({ error: { code: "E-MERGE-SIGN" } });
      expect("error" in result && result.error.fix).toBe(
        `Merge polaris/A at ${s.head} into main and sign it yourself, then accept with mergedHead ${s.head}.`
      );
      expect(ran("repository")).toBeNull();
      expect(ran("host")).toBeNull();
      await untouched(s.root, before);
    },
    HEAVY_GIT_MS
  );

  test(
    "a signing program that fails refuses with the fix and leaves the Lead's tree as it was",
    async () => {
      const { gitconfig, hostConfig, ran, signer } = signing();
      hostConfig(`[gpg]\n\tprogram = ${signer("host", false)}`);
      const { s, before } = await diverged(true);

      const result = await signedMerge(s, gitconfig);

      expect(result).toMatchObject({ error: { code: "E-MERGE-SIGN" } });
      expect("error" in result && result.error.fix).toContain("and sign it yourself, then accept");
      expect(ran("host")).not.toBeNull();
      await untouched(s.root, before);
    },
    HEAVY_GIT_MS
  );

  /** A signer that takes `seconds`, forked; resolves once it has started. */
  const slowMerge = async (seconds: number) => {
    const { gitconfig, hostConfig, markers, ran, signer } = signing();
    const path = join(markers, "slow.sh");
    const fast = readFileSync(signer("slow", true).replaceAll("/", sep), "utf8");
    writeFileSync(path, fast.replace("cat >/dev/null\n", `cat >/dev/null\nsleep ${seconds}\n`));
    chmodSync(path, 0o755);
    hostConfig(`[gpg]\n\tprogram = ${slash(path)}`);
    const { s, before } = await diverged(true);

    return { s, before, gitconfig, ran };
  };

  const interruptMerge = async (seconds: number) => {
    const { s, before, gitconfig, ran } = await slowMerge(seconds);
    const saved = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = gitconfig;
    const fiber = Effect.runFork(mergeClaim(s.graph, s.attempt, s.root, s.head));

    try {
      for (let waited = 0; ran("slow") === null && waited < HEAVY_GIT_MS; waited += 20)
        await Bun.sleep(20);
      expect(ran("slow")).not.toBeNull();
    } finally {
      await Effect.runPromise(Fiber.interrupt(fiber));

      if (saved === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = saved;
    }

    return { s, before };
  };

  test(
    "an interrupted merge that finishes in time goes in whole before the interrupt ends",
    async () => {
      const { s, before } = await interruptMerge(1);
      expect(await gitText(s.root, ["rev-parse", "HEAD^1", "HEAD^2"])).toBe(`${before}\n${s.head}`);
      expect(await gitText(s.root, ["status", "--porcelain"])).toBe("");
    },
    HEAVY_GIT_MS
  );

  test(
    "an interrupted merge killed past its deadline leaves the Lead's tree as it was",
    async () => {
      const { s, before } = await interruptMerge(60);
      await untouched(s.root, before);
      expect(existsSync(join(s.root, "work.txt"))).toBe(false);
    },
    HEAVY_GIT_MS
  );

  /** Every name Windows or git could find `programs` by, planted in the Lead's checkout root. */
  const plantAll = (root: string, programs: ReadonlyArray<string>) => {
    const names = programs.flatMap(plantedNames);
    appendFileSync(join(root, ".git/info/exclude"), `${[...names, "*.ran"].join("\n")}\n`);

    return names.map((name) => plant(root, name));
  };

  test.each([
    ["a bare gpg.program", "[gpg]\n\tprogram = polaris-test-gpg", ["polaris-test-gpg", "gpg"]],
    [
      "a bare gpg.ssh.defaultKeyCommand",
      '[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tdefaultKeyCommand = polaris-test-gpg -L',
      ["polaris-test-gpg", "ssh-keygen", "ssh-add"],
    ],
  ])(
    "finds %s on PATH, never a program planted in the Lead's checkout",
    async (_, config, programs) => {
      const { gitconfig, hostConfig, markers } = signing();
      const bin = join(markers, "bin");

      const host = plant(
        bin,
        process.platform === "win32" ? "polaris-test-gpg.exe" : "polaris-test-gpg"
      );

      hostConfig(config);
      const { s, before } = await diverged(true);
      const planted = plantAll(s.root, programs);

      const result = await signedMerge(s, gitconfig, bin);

      expect(result).toMatchObject({ error: { code: "E-MERGE-SIGN" } });
      expect(recorded(host)).not.toBeNull();
      expect(planted.filter((p) => recorded(p) !== null)).toEqual([]);
      await untouched(s.root, before);
    },
    HEAVY_GIT_MS * 2
  );

  test.each([
    ["~otheruser/key, which git may not expand", "~otheruser/key"],
    ["a key file planted in the repository", "planted_key"],
  ])(
    "refuses an ssh signing key named by %s and never runs the signer",
    async (_, key) => {
      const { gitconfig, hostConfig, ran, signer } = signing();
      hostConfig(
        `[gpg]\n\tformat = ssh\n[gpg "ssh"]\n\tprogram = ${signer("host", true)}\n[user]\n\tsigningkey = ${key}`
      );
      const { s, before } = await diverged(true);
      write(s.root, "planted_key", "not a key\n");
      appendFileSync(join(s.root, ".git/info/exclude"), "planted_key\n");

      const result = await signedMerge(s, gitconfig);

      expect(result).toMatchObject({ error: { code: "E-MERGE-SIGN" } });
      expect("error" in result && result.error.message).toContain(
        "names a signing key by a relative path"
      );
      expect(ran("host")).toBeNull();
      await untouched(s.root, before);
    },
    HEAVY_GIT_MS
  );
});

test(
  "Accept's merge refuses a head other than the claimed one and merges nothing",
  async () => {
    const s = await setup();
    const before = await leadHead(s.root);

    expect(await merge(s, before)).toMatchObject({ error: { code: "E-MERGED-HEAD" } });
    expect(await leadHead(s.root)).toBe(before);
  },
  HEAVY_GIT_MS
);
