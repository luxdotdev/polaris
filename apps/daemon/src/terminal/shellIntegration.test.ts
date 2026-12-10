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
import { prepareShellIntegration, removeFishNonceFile, shellLaunch } from "./shellIntegration.ts";

const directory = "/state/shell-integration";

const enabled = () => true;

const launchOf = (shell: string) => ({
  command: [`/bin/${shell}`, "-l"],
  env: { ZDOTDIR: "/custom zsh" },
});

test("only the implicit supported login shell gets integration and its own environment", () => {
  const zsh = launchOf("zsh");
  expect(shellLaunch(zsh, false, directory, enabled)).toBe(zsh);
  expect(shellLaunch(zsh, true, null, enabled)).toBe(zsh);
  expect(shellLaunch(zsh, true, directory, () => false)).toBe(zsh);
  const sh = launchOf("sh");
  expect(shellLaunch(sh, true, directory, enabled)).toBe(sh);
  const integrated = shellLaunch(zsh, true, directory, enabled);
  expect(integrated.command).toBe(zsh.command);
  expect(integrated.env).toMatchObject({ ZDOTDIR: directory, POLARIS_ZSH_ZDOTDIR: "/custom zsh" });
  expect(zsh.env).toEqual({ ZDOTDIR: "/custom zsh" });
  const bash = launchOf("bash");
  expect(shellLaunch(bash, true, directory, enabled).command).toContain("-il");
});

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

test("implicit integrated shells have different 128-bit Terminal nonces", () => {
  const first = shellLaunch(launchOf("zsh"), true, directory, enabled);
  const second = shellLaunch(launchOf("zsh"), true, directory, enabled);
  expect(first.shellIntegrationNonce ?? "").toMatch(/^[a-f0-9]{32}$/);
  expect(first.shellIntegrationNonce).not.toBe(second.shellIntegrationNonce);
  expect(first.env.POLARIS_SHELL_INTEGRATION_NONCE).toBe(first.shellIntegrationNonce);
});

test.skipIf(process.platform === "win32")(
  "Fish bootstrap is single-use, private, and out of argv and env",
  async () => {
    const root = newTempDir("polaris-shell-fish-");

    try {
      const dir = prepareShellIntegration(root);

      if (dir === null) throw new Error("no shell integration directory");
      const fish = shellLaunch(launchOf("fish"), true, dir, enabled);
      const { fishNonceFile, shellIntegrationNonce } = fish;

      if (fishNonceFile === undefined || shellIntegrationNonce === undefined)
        throw new Error("no Fish bootstrap");
      expect(lstatSync(fishNonceFile).mode & 0o777).toBe(0o600);
      expect(lstatSync(dir).mode & 0o777).toBe(0o700);
      expect(readFileSync(fishNonceFile, "utf8") === `${shellIntegrationNonce}\n`).toBe(true);
      expect(JSON.stringify([fish.env, fish.command]).includes(shellIntegrationNonce)).toBe(false);
      removeFishNonceFile(fishNonceFile);
      expect(existsSync(fishNonceFile)).toBe(false);
    } finally {
      await removeTempDirSettled(root);
    }
  }
);

for (const [label, scriptName, bin] of [
  ["zsh", ".zshenv", Bun.which("zsh")],
  ["bash", "bash-rc", Bun.which("bash")],
  ["system bash", "bash-rc", process.platform === "darwin" ? "/bin/bash" : null],
  ["fish", "fish-init", Bun.which("fish")],
] as const) {
  test.skipIf(process.platform === "win32" || !bin)(
    `${label} integration script parses with no syntax errors`,
    () => {
      const result = Bun.spawnSync([bin!, "-n"], {
        stdin: new TextEncoder().encode(integrationScripts[scriptName]),
      });

      expect(result.exitCode).toBe(0);
      expect(result.stderr.toString()).toBe("");
    }
  );
}
