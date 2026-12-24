import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { integrationScripts } from "./integrationScripts.ts";
import { prepareShellIntegration, removeNonceFile, shellLaunch } from "./shellIntegration.ts";

const enabled = () => true;

const launchOf = (shell: string) => ({
  command: [`/bin/${shell}`, "-l"],
  env: { ZDOTDIR: "/custom zsh" },
});

/** Runs `body` with a directory as `prepareShellIntegration` makes it, then removes it. */
const withDirectory = async (body: (dir: string) => void) => {
  const root = newTempDir("polaris-shell-launch-");

  try {
    const dir = prepareShellIntegration(root);

    if (dir === null) throw new Error("no shell integration directory");
    body(dir);
  } finally {
    await removeTempDirSettled(root);
  }
};

test.skipIf(process.platform === "win32")(
  "only the implicit supported login shell gets integration and its own environment",
  () =>
    withDirectory((dir) => {
      const zsh = launchOf("zsh");
      expect(shellLaunch(zsh, false, dir, enabled)).toBe(zsh);
      expect(shellLaunch(zsh, true, null, enabled)).toBe(zsh);
      expect(shellLaunch(zsh, true, dir, () => false)).toBe(zsh);
      expect(shellLaunch(zsh, true, join(dir, "gone"), enabled)).toBe(zsh);
      const sh = launchOf("sh");
      expect(shellLaunch(sh, true, dir, enabled)).toBe(sh);
      const integrated = shellLaunch(zsh, true, dir, enabled);
      expect(integrated.command).toBe(zsh.command);
      expect(integrated.env).toMatchObject({ ZDOTDIR: dir, POLARIS_ZSH_ZDOTDIR: "/custom zsh" });
      expect(zsh.env).toEqual({ ZDOTDIR: "/custom zsh" });
      const bash = launchOf("bash");
      expect(shellLaunch(bash, true, dir, enabled).command).toContain("-il");
    })
);

test.skipIf(process.platform === "win32")(
  "shim files are private and a replaced or writable directory is refused",
  async () => {
    const root = newTempDir("polaris-shell-mode-");

    try {
      const dir = prepareShellIntegration(root);
      expect(dir).not.toBeNull();
      expect(lstatSync(dir!).mode & 0o777).toBe(0o700);

      for (const file of readdirSync(dir!))
        expect(lstatSync(join(dir!, file)).mode & 0o777).toBe(0o600);

      chmodSync(dir!, 0o770);
      expect(prepareShellIntegration(root)).toBeNull();
      renameSync(dir!, join(root, "private"));
      symlinkSync(join(root, "private"), dir!);
      expect(prepareShellIntegration(root)).toBeNull();
      chmodSync(root, 0o777);
      expect(prepareShellIntegration(root)).toBeNull();
    } finally {
      await removeTempDirSettled(root);
    }
  }
);

for (const shell of ["zsh", "bash", "fish"]) {
  test.skipIf(process.platform === "win32")(
    `${shell} gets its own 128-bit nonce in a private file, not in its argv or environment`,
    () =>
      withDirectory((dir) => {
        const [first, second] = [1, 2].map(() => shellLaunch(launchOf(shell), true, dir, enabled));
        const { nonceFile, shellIntegrationNonce: nonce } = first!;

        if (nonceFile === undefined || nonce === undefined) throw new Error("no nonce");
        expect(nonce).toMatch(/^[a-f0-9]{32}$/);
        expect(nonce === second!.shellIntegrationNonce).toBe(false);
        expect(lstatSync(nonceFile).mode & 0o777).toBe(0o600);
        expect(readFileSync(nonceFile, "utf8") === `${nonce}\n`).toBe(true);
        expect(JSON.stringify([first!.env, first!.command]).includes(nonce)).toBe(false);
        removeNonceFile(nonceFile);
        expect(existsSync(nonceFile)).toBe(false);
      })
  );
}

for (const [label, scriptName, bin] of [
  ["zsh", ".zshenv", Bun.which("zsh")],
  ["bash", "bash-rc", Bun.which("bash")],
  ["system bash", "bash-rc", process.platform === "darwin" ? "/bin/bash" : null],
  ["fish", "fish-init", Bun.which("fish")],
] as const) {
  test.skipIf(process.platform === "win32" || !bin)(
    `${label} integration script parses with no syntax errors`,
    () => {
      const result = Bun.spawnSync([bin!, "-n", "-c", integrationScripts[scriptName]]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr.toString()).toBe("");
    }
  );
}
