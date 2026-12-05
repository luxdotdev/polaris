/**
 * The live rig's outside pieces (docs/research/remote-agents-live-check.md): a throwaway Postgres
 * cluster under /tmp and cloudflared quick tunnels. Each one stops with what started it.
 */
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SQL } from "bun";

/** A port nothing listens on now. */
export const freePort = () => {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const port = probe.port ?? 0;

  void probe.stop(true);

  return port;
};

const PG_BIN = process.env["POLARIS_RIG_PG_BIN"] ?? "/opt/homebrew/opt/postgresql@17/bin";

// Postgres refuses to start on macOS without a valid locale ("postmaster became multithreaded").
const PG_ENV = { ...process.env, LC_ALL: "en_US.UTF-8", LANG: "en_US.UTF-8" };

const quiet = (command: Array<string>) => {
  const done = Bun.spawnSync(command, { stdout: "pipe", stderr: "pipe", env: PG_ENV });

  if (done.exitCode !== 0)
    throw new Error(`${command.join(" ")} failed: ${done.stderr.toString().trim()}`);
};

/** A Postgres cluster in `dir` on 127.0.0.1, with a random password and one database per name. */
export const startPostgres = async (dir: string, names: ReadonlyArray<string>) => {
  const data = join(dir, "pg");
  const port = freePort();
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("hex");
  const pwfile = join(dir, "pg-password");

  writeFileSync(pwfile, password, { mode: 0o600 });
  quiet([
    join(PG_BIN, "initdb"),
    "-D",
    data,
    "-U",
    "postgres",
    "--auth=scram-sha-256",
    `--pwfile=${pwfile}`,
    "-E",
    "UTF8",
  ]);
  rmSync(pwfile);
  quiet([
    join(PG_BIN, "pg_ctl"),
    "-D",
    data,
    "-l",
    join(dir, "pg.log"),
    "-o",
    `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1`,
    "-w",
    "start",
  ]);

  const admin = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  const client = new SQL(admin);

  for (const name of names) await client.unsafe(`create database ${name}`);
  await client.close();

  return {
    url: (name: string) => `postgres://postgres:${password}@127.0.0.1:${port}/${name}`,
    stop: () => {
      Bun.spawnSync([join(PG_BIN, "pg_ctl"), "-D", data, "-m", "fast", "-w", "stop"], {
        env: PG_ENV,
      });
      rmSync(data, { recursive: true, force: true });
    },
  };
};

const TUNNEL_URL = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

/** A cloudflared quick tunnel to `port`; resolves once its public URL answers. */
export const startTunnel = async (port: number, logFile: string) => {
  const child = Bun.spawn(
    ["cloudflared", "tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`],
    { stdout: "ignore", stderr: "pipe" }
  );

  const decoder = new TextDecoder();
  const reader = child.stderr.getReader();
  const log = Bun.file(logFile).writer();
  let seen = "";
  let url: string | undefined;
  const deadline = Date.now() + 60_000;

  while (url === undefined) {
    if (Date.now() > deadline) throw new Error(`cloudflared gave no URL; see ${logFile}`);
    const { value, done } = await reader.read();

    if (done) throw new Error(`cloudflared exited; see ${logFile}`);
    const chunk = decoder.decode(value);
    void log.write(chunk);
    seen += chunk;
    url = TUNNEL_URL.exec(seen)?.[0];
  }

  // Keep draining its log so the pipe never fills.
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();

      if (done) break;
      void log.write(value);
      await log.flush();
    }
  })();

  const origin = url;
  await waitForTunnel(origin);

  return {
    origin,
    stop: async () => {
      child.kill("SIGTERM");
      await child.exited;
      await log.end();
    },
  };
};

/** A fresh quick tunnel takes a few seconds to resolve and route; this waits for `/healthz`. */
const waitForTunnel = async (origin: string) => {
  const deadline = Date.now() + 90_000;

  for (;;) {
    const ok = await fetch(`${origin}/healthz`).then(
      (response) => response.ok,
      () => false
    );

    if (ok) return;

    if (Date.now() > deadline) throw new Error(`${origin} never answered /healthz`);
    await Bun.sleep(1_000);
  }
};
