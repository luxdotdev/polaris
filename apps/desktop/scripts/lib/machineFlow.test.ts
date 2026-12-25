import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userPathAsync } from "@polaris/client/userPath";
import { standInPolaris } from "../../src/main/machines/fakeHost.testing.ts";
import { prepareFakeHost } from "./machineFlow.ts";

const executable = (path: string, body: string) => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);

  return path;
};

test.skipIf(process.platform === "win32")(
  "the app finds the fake Host's ssh even when the login shell's PATH has another (ENG-919)",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "polaris-fake-host-"));

    try {
      const userBin = join(root, "user-bin");
      mkdirSync(userBin);
      executable(join(userBin, "ssh"), "exit 255");

      // A login shell whose startup files put the user's own ssh first; $4 is the command after -i -l -c.
      const shell = executable(
        join(root, "login-shell"),
        `PATH='${userBin}':/usr/bin:/bin; export PATH; eval "$4"`
      );

      const host = prepareFakeHost(join(root, "remote"));
      const path = await userPathAsync({ env: { SHELL: shell, HOME: root, ...host.env } });

      expect(Bun.which("ssh", { PATH: path })).toBe(join(root, "remote", "bin", "ssh"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);

test.skipIf(process.platform === "win32")(
  "a Daemon the fake Host starts reports its build's version and leaves the user's gateway port (ENG-1774)",
  () => {
    // A short root: the socket path must stay under ~104 bytes.
    const home = mkdtempSync("/tmp/polaris-stand-in-");

    try {
      mkdirSync(join(home, ".polaris"));
      const seen = join(home, "seen");

      // Stands in for the Daemon: records the version and port it was given, then opens the socket.
      const daemon = join(home, "daemon.ts");
      writeFileSync(
        daemon,
        `await Bun.write(${JSON.stringify(seen)}, (process.env.POLARIS_BUILD_VERSION ?? "source") + " " + (process.env.POLARIS_GATEWAY_PORT ?? "default"));
Bun.listen({ unix: process.env.POLARIS_HOME + "/daemon.sock", socket: { data() {} } });`
      );

      const polaris = executable(
        join(home, "polaris"),
        standInPolaris({ version: "1.0.0", platform: "test", daemon: [process.execPath, daemon] })
      );

      const { POLARIS_GATEWAY_PORT: _port, POLARIS_BUILD_VERSION: _version, ...env } = process.env;
      const installed = spawnSync(polaris, ["install"], { env: { ...env, HOME: home } });

      expect(installed.status).toBe(0);
      expect(readFileSync(seen, "utf8")).toBe("1.0.0 0");
    } finally {
      spawnSync("sh", ["-c", `kill "$(cat '${home}/.polaris/stand-in.pid')"`]);
      rmSync(home, { recursive: true, force: true });
    }
  }
);
