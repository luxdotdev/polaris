import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userPathAsync } from "@polaris/client/userPath";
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
