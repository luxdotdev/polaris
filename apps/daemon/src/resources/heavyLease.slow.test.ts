import { expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { connectRpc, socketTransport } from "@polaris/client";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { Effect } from "effect";
import { posixTest } from "../platform/testing.ts";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";

const main = resolve(import.meta.dir, "../main.ts");

const leases = resolve(import.meta.dir, "../../../../tooling/leases.ts");

const eventually = async (predicate: () => Promise<boolean>) => {
  for (let n = 0; n < 500; n++) {
    if (await predicate().catch(() => false)) return;
    await Bun.sleep(20);
  }

  throw new Error("heavy lease condition did not become true");
};

// The command writes its pid to `marker` once it runs, then waits.
const HOLD =
  'const fs = require("node:fs"), to = process.argv[1]; fs.writeFileSync(to + ".tmp", String(process.pid)); fs.renameSync(to + ".tmp", to); setInterval(() => {}, 1000)';

posixTest("Windows bug: polaris lease gates its command through /bin/sh and fd 3 (ENG-318)")(
  "bun run lease heavy holds the Host's heavy lease for its session and frees it when the holder is killed",
  async () => {
    const home = newTempDir("polaris-heavy-", { short: true });

    const env = {
      ...process.env,
      POLARIS_HANDOFF: undefined,
      POLARIS_HOME: home,
      POLARIS_HOST_SOCKET: localEndpoint(home),
      POLARIS_BINARY: undefined,
      POLARIS_LEASE_HELD: undefined,
      POLARIS_SESSION_ID: "heavy-worker",
    };

    const daemon = Bun.spawn([process.execPath, main, "serve", "--foreground"], {
      env,
      stdout: "ignore",
      stderr: "ignore",
    });

    const spawned: Bun.Subprocess[] = [];
    const pids: number[] = [];

    const snapshot = () =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const { client } = yield* connectRpc(yield* socketTransport(localEndpoint(home)));

            return yield* client["host.resources.get"]({});
          })
        ).pipe(Effect.timeout(3000))
      );

    const take = (name: string) => {
      const marker = join(home, name);

      const child = Bun.spawn(
        [process.execPath, leases, "heavy", "--", process.execPath, "-e", HOLD, marker],
        { env, stdout: "ignore", stderr: "ignore" }
      );

      spawned.push(child);

      return marker;
    };

    try {
      await eventually(async () =>
        (await snapshot()).resources.some((r) => r.name === "heavy" && r.capacity === 1)
      );

      const first = take("first");
      await eventually(async () => existsSync(first));
      const firstPid = Number(readFileSync(first, "utf8"));
      pids.push(firstPid);

      const held = (await snapshot()).resourceLeases;
      expect(held.map((l) => [l.resource, l.processId, l.sessionId])).toEqual([
        ["heavy", firstPid, "heavy-worker"],
      ]);

      const second = take("second");
      await eventually(async () => (await snapshot()).waiting.length === 1);
      expect(existsSync(second)).toBe(false);

      process.kill(firstPid, "SIGKILL");
      await eventually(async () => existsSync(second));
      const secondPid = Number(readFileSync(second, "utf8"));
      pids.push(secondPid);
      expect((await snapshot()).resourceLeases.map((l) => l.processId)).toEqual([secondPid]);

      process.kill(secondPid, "SIGKILL");
      await eventually(async () => (await snapshot()).resourceLeases.length === 0);
    } finally {
      for (const child of spawned) if (child.exitCode === null) child.kill("SIGKILL");

      for (const pid of pids) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }

      daemon.kill();
      await daemon.exited;
      removeTempDir(home);
    }
  },
  60_000
);
