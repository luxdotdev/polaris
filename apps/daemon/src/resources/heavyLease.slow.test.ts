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
  while (!(await predicate().catch(() => false))) await Bun.sleep(20);
};

// The command writes its pid to `marker` once it runs, then waits.
const HOLD =
  'const fs = require("node:fs"), to = process.argv[1]; fs.writeFileSync(to + ".tmp", String(process.pid)); fs.renameSync(to + ".tmp", to); setInterval(() => {}, 1000)';

const posix = posixTest(
  "Windows bug: polaris lease gates its command through /bin/sh and fd 3 (ENG-318)"
);

/** A throwaway Daemon with its own local locks, and holders of its heavy lease; all stopped after. */
const withDaemon = async (body: (host: Awaited<ReturnType<typeof startHost>>) => Promise<void>) => {
  const host = await startHost();

  try {
    await body(host);
  } finally {
    await host.stop();
  }
};

const startHost = async () => {
  const home = newTempDir("polaris-heavy-", { short: true });

  const env = {
    ...process.env,
    POLARIS_HANDOFF: undefined,
    POLARIS_HOME: home,
    POLARIS_HOST_SOCKET: localEndpoint(home),
    POLARIS_BINARY: undefined,
    POLARIS_LEASE_HELD: undefined,
    POLARIS_LEASE_LOCK_DIR: home,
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

  /** Runs `bun run lease heavy`; without the socket, as an fx worker's shell does (ENG-1743). */
  const take = (name: string, socket: "socket" | "no socket" = "socket") => {
    const marker = join(home, name);

    const child = Bun.spawn(
      [process.execPath, leases, "heavy", "--", process.execPath, "-e", HOLD, marker],
      {
        env: socket === "socket" ? env : { ...env, POLARIS_HOST_SOCKET: undefined },
        stdout: "ignore",
        stderr: "pipe",
      }
    );

    spawned.push(child);

    const runs = async () => {
      await eventually(async () => existsSync(marker));
      const pid = Number(readFileSync(marker, "utf8"));
      pids.push(pid);

      return pid;
    };

    /** Resolves once it says it waits on `what`; fails as soon as its command runs instead. */
    const waitsOn = async (what: string) => {
      const reader = child.stderr.getReader();
      const decoder = new TextDecoder();
      let said = "";

      const ran = eventually(async () => existsSync(marker)).then(() => {
        throw new Error(`${name}'s command ran without waiting on ${what}`);
      });

      const reads = async () => {
        while (!said.includes(`waiting on ${what}`)) {
          const { done, value } = await reader.read();

          if (done) throw new Error(`${name} never waited on ${what}: ${said}`);
          said += decoder.decode(value, { stream: true });
        }
      };

      await Promise.race([reads(), ran]);
    };

    return { child, runs, waitsOn, started: () => existsSync(marker) };
  };

  const stop = async () => {
    for (const child of spawned) if (child.exitCode === null) child.kill("SIGKILL");

    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
    }

    daemon.kill();
    await daemon.exited;
    removeTempDir(home);
  };

  await eventually(async () =>
    (await snapshot()).resources.some((r) => r.name === "heavy" && r.capacity === 1)
  );

  return { snapshot, take, stop, localLock: join(home, "polaris-heavy.lock") };
};

posix(
  "bun run lease heavy holds the Host's heavy lease for its session and frees it when the holder is killed",
  () =>
    withDaemon(async ({ snapshot, take }) => {
      const firstPid = await take("first").runs();
      const held = (await snapshot()).resourceLeases;
      expect(held.map((l) => [l.resource, l.processId, l.sessionId])).toEqual([
        ["heavy", firstPid, "heavy-worker"],
      ]);

      const second = take("second");
      await eventually(async () => (await snapshot()).waiting.length === 1);
      expect(second.started()).toBe(false);

      process.kill(firstPid, "SIGKILL");
      const secondPid = await second.runs();
      expect((await snapshot()).resourceLeases.map((l) => l.processId)).toEqual([secondPid]);

      process.kill(secondPid, "SIGKILL");
      await eventually(async () => (await snapshot()).resourceLeases.length === 0);
    }),
  60_000
);

posix(
  "a lease held through the Daemon keeps out a run without the Host socket until its command dies (ENG-1743)",
  () =>
    withDaemon(async ({ take, localLock }) => {
      const holder = take("daemon");
      const pid = await holder.runs();
      // The command alone must hold it: its wrapper is gone before the other run starts.
      holder.child.kill("SIGKILL");
      await holder.child.exited;

      const other = take("local", "no socket");
      await other.waitsOn(localLock);
      expect(other.started()).toBe(false);

      process.kill(pid, "SIGKILL");
      await other.runs();
    }),
  60_000
);

posix(
  "a lease held without the Host socket keeps out a run the Daemon grants, until its holder dies (ENG-1743)",
  () =>
    withDaemon(async ({ take, localLock }) => {
      const holder = take("local", "no socket");
      const pid = await holder.runs();

      const other = take("daemon");
      await other.waitsOn(localLock);
      expect(other.started()).toBe(false);

      holder.child.kill("SIGKILL");
      process.kill(pid, "SIGKILL");
      await other.runs();
    }),
  60_000
);
