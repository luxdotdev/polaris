import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ConstellationStats } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { EventStore } from "../../store/EventStore.ts";
import { CID } from "../../engine/constellation.testing.ts";
import { seedStats } from "./store.testing.ts";
import { localEndpoint } from "@polaris/protocol/endpoint";
import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";

import { repositoryEnv } from "../../service/childEnv.ts";

type LogReader = {
  read(): Promise<{ done: true } | { done: false; value: Uint8Array }>;
};

const readyLine = async (reader: LogReader) => {
  const decoder = new TextDecoder();
  let logs = "";

  while (!logs.includes("Daemon listening on")) {
    const chunk = await reader.read();

    if (chunk.done) throw new Error(`Daemon stopped before listening: ${logs}`);
    logs = (logs + decoder.decode(chunk.value, { stream: true })).slice(-8192);
  }
};

const drain = async (reader: LogReader) => {
  while (!(await reader.read()).done) {
    // Keep draining until the Daemon exits.
  }
};

test("the real CLI reads Stats over RPC from an isolated Daemon and emits decodable JSON", async () => {
  const home = newTempDir("polaris-stats-cli-", { short: true });
  const main = resolve(import.meta.dir, "../../main.ts");

  const env = repositoryEnv(process.env, {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_CACHE_HOME: join(home, "cache"),
    CODEX_HOME: join(home, "codex"),
    CLAUDE_CONFIG_DIR: join(home, "claude"),
    POLARIS_HOME: home,
    POLARIS_HOST_SOCKET: localEndpoint(home),
    POLARIS_BENCH_HARNESS: "1",
  });

  try {
    await Effect.runPromise(
      seedStats.pipe(Effect.provide(EventStore.layerSqlite(join(home, "state.sqlite"))))
    );

    const daemon = Bun.spawn([process.execPath, main, "serve", "--foreground"], {
      cwd: home,
      env,
      stdout: "pipe",
      stderr: "ignore",
      timeout: 60_000,
      killSignal: "SIGKILL",
    });

    const reader = daemon.stdout.getReader();

    try {
      // Opening a Windows named pipe to test readiness would itself take a connection.
      await readyLine(reader);
      const daemonOutput = drain(reader);

      try {
        const child = Bun.spawn(
          [process.execPath, main, "constellation", "stats", "c1", "--json"],
          {
            cwd: home,
            env,
            stdout: "pipe",
            stderr: "pipe",
            timeout: 40_000,
            killSignal: "SIGKILL",
          }
        );

        try {
          const [output, errors, exit] = await Promise.all([
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
            child.exited,
          ]);

          expect(exit).toBe(0);
          expect(errors).toBe("");
          assertStats(output, home);
        } finally {
          if (child.exitCode === null) child.kill("SIGKILL");
          await child.exited;
        }
      } finally {
        daemon.kill("SIGTERM");
        await Promise.all([daemon.exited, daemonOutput]);
      }
    } finally {
      if (daemon.exitCode === null) daemon.kill("SIGKILL");
      await daemon.exited;
      reader.releaseLock();
    }
  } finally {
    await removeTempDirSettled(home);
  }
}, 65_000);

const assertStats = (output: string, home: string) => {
  const stats = Schema.decodeUnknownSync(Schema.fromJsonString(ConstellationStats))(output);
  expect(stats.constellationId).toBe(CID);
  expect(stats.lead.wakeups).toBe(2);
  expect(stats.usage.total.tokens.input).toBe(0);
  expect(stats.workers.attempts).toHaveLength(2);
  expect(output).toContain('"api-equivalent-estimate"');
  expect(output).toContain('"staleMs": 0');
  expect(existsSync(join(home, "usage.sqlite"))).toBe(true);
};
