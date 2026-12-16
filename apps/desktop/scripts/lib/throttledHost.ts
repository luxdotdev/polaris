/**
 * A remote Host for live checks: the smoke test's stand-in `ssh` (alias `fake-studio`, HOME at a
 * temporary directory) whose Daemon is this repo's from source, with its bridge's output piped
 * through a throttle. The throttle's rate (bytes/s, 0 for unlimited) is read from a file, and a
 * drop file makes it cut the bridge once, as a lost connection does.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import {
  fakeSshScript,
  hostPlatform,
  writeDist,
} from "../../src/main/machines/fakeHost.testing.ts";
import { REPO_ROOT } from "./electron.ts";

export const THROTTLED_ALIAS = "fake-studio";

const THROTTLE = `import { existsSync, readFileSync, unlinkSync } from "node:fs";
const [rateFile, dropFile] = process.argv.slice(2);
const out = Bun.stdout.writer();
const drop = () => {
  if (!existsSync(dropFile)) return;
  unlinkSync(dropFile);
  try { process.kill(process.ppid, "SIGKILL"); } catch {}
  process.exit(1);
};
const rate = () => Number(readFileSync(rateFile, "utf8").trim()) || 0;
for await (const chunk of Bun.stdin.stream()) {
  let at = 0;
  while (at < chunk.length) {
    drop();
    const limit = rate();
    const n = limit === 0 ? chunk.length - at : Math.max(1, Math.floor(limit / 20));
    out.write(chunk.subarray(at, at + n));
    await out.flush();
    at += n;
    if (limit !== 0) await Bun.sleep(50);
  }
}
`;

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const decodeVersion = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String }))
);

export interface ThrottledHost {
  readonly env: Record<string, string>;
  /** The stand-in ssh, for `settings.json`'s `sshBinary` (the user's PATH may find another first). */
  readonly ssh: string;
  readonly home: string;
  /** Bytes per second through the bridge, 0 for unlimited. */
  readonly setRate: (bytesPerSecond: number) => void;
  /** Cuts the current bridge at its next chunk; the Client then reconnects. */
  readonly drop: () => void;
  readonly stop: () => void;
}

export const prepareThrottledHost = (root: string): ThrottledHost => {
  const home = join(root, "h");
  const bin = join(root, "bin");
  const dist = join(root, "dist");
  const sshHome = join(root, "me");
  const rateFile = join(root, "rate");
  const dropFile = join(root, "drop");
  const main = join(REPO_ROOT, "apps/daemon/src/main.ts");

  for (const dir of [home, bin, join(sshHome, ".ssh")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(bin, "ssh"), fakeSshScript(THROTTLED_ALIAS, home));
  chmodSync(join(bin, "ssh"), 0o755);
  writeFileSync(
    join(sshHome, ".ssh", "config"),
    `Host ${THROTTLED_ALIAS}\n  HostName studio.test\n  User synthetic\n`
  );
  writeFileSync(rateFile, "0");
  writeFileSync(join(bin, "throttle.ts"), THROTTLE);
  writeFileSync(
    join(bin, "daemon.sh"),
    [
      "#!/bin/sh",
      'if [ "$1" = bridge ]; then',
      `  bun ${quote(main)} bridge | bun ${quote(join(bin, "throttle.ts"))} ${quote(rateFile)} ${quote(dropFile)}`,
      "else",
      `  exec bun ${quote(main)} "$@"`,
      "fi",
      "",
    ].join("\n")
  );
  chmodSync(join(bin, "daemon.sh"), 0o755);

  const { version } = decodeVersion(
    readFileSync(join(REPO_ROOT, "apps/daemon/package.json"), "utf8")
  );

  writeDist(dist, { version, platform: hostPlatform(), daemon: [join(bin, "daemon.sh")] });

  const installed = spawnSync(join(dist, hostPlatform(), "polaris"), ["install"], {
    env: { PATH: process.env.PATH, HOME: home, POLARIS_BENCH_HARNESS: "1" },
  });

  if (installed.status !== 0)
    throw new Error(`remote install failed: ${installed.stderr.toString()}`);
  const pidFile = join(home, ".polaris", "stand-in.pid");

  return {
    home,
    ssh: join(bin, "ssh"),
    env: {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      POLARIS_DESKTOP_DAEMON_DIST: dist,
      POLARIS_DESKTOP_SSH_HOME: sshHome,
    },
    setRate: (bytesPerSecond) => writeFileSync(rateFile, String(bytesPerSecond)),
    drop: () => writeFileSync(dropFile, ""),
    stop: () => {
      if (!existsSync(pidFile)) return;

      try {
        process.kill(Number(readFileSync(pidFile, "utf8").trim()), "SIGTERM");
      } catch {
        // Already gone.
      }
    },
  };
};
