import { spawn } from "node:child_process";
import { join } from "node:path";
import { REPO_ROOT } from "./electron.ts";

/** The targets any machine can build; CI's Daemon build job names the same ones. */
const PORTABLE_TARGETS = [
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "windows-x64",
];

/** What this machine builds: every target on a Mac (none named), else all but darwin, which needs codesign. */
export const daemonTargets = (platform: string = process.platform): ReadonlyArray<string> =>
  platform === "darwin" ? [] : PORTABLE_TARGETS;

/** Refresh every target together: a new manifest version discards older target entries. */
export const prepareDaemonBuilds = (env = process.env): Promise<void> => {
  if (env.POLARIS_DESKTOP_DAEMON_DIST) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const child = spawn("bun", [join(REPO_ROOT, "scripts/build-daemon.ts"), ...daemonTargets()], {
      cwd: REPO_ROOT,
      stdio: "inherit",
    });

    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Daemon builds failed (exit ${code})`))
    );
  });
};
