import { expect, test } from "bun:test";
import { chmodSync, lstatSync, readdirSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";
import { prepareShellIntegration, shellLaunch } from "./shellIntegration.ts";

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
  expect(shellLaunch(zsh, true, directory, enabled)).toEqual({
    command: zsh.command,
    env: { ZDOTDIR: directory, POLARIS_ZSH_ZDOTDIR: "/custom zsh" },
  });
  expect(zsh.env).toEqual({ ZDOTDIR: "/custom zsh" });
  const bash = launchOf("bash");
  expect(shellLaunch(bash, true, directory, enabled)).toEqual({
    env: bash.env,
    command: ["/bin/bash", "--rcfile", `${directory}/bash-rc`, "-i"],
  });
  const fish = shellLaunch(launchOf("fish"), true, directory, enabled);
  expect(fish.command.slice(0, 4)).toEqual([
    "/bin/fish",
    "-l",
    "--features=no-mark-prompt",
    "--init-command",
  ]);
  expect(fish.command[4]).not.toContain(directory);
  expect(fish.env.POLARIS_FISH_INIT).toBe(`${directory}/fish-init`);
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
