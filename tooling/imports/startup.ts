#!/usr/bin/env bun
/**
 * Starts the Daemon from source and holds the modules it really loaded to the limits in
 * `budget.json`. `check.ts` counts the static graph; this also counts what only a run shows, such
 * as a Layer that imports while it builds.
 *
 *   bun tooling/imports/startup.ts [--runs <n>]
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { Option, Schema } from "effect";
import budget from "./budget.json";
import { isDependency, readGraph } from "./graph.ts";

const ROOT = resolve(import.meta.dir, "../..");

const START_MS = 60_000;

const Report = Schema.fromJsonString(
  Schema.Struct({ polarisModules: Schema.Struct({ paths: Schema.Array(Schema.String) }) })
);

const decodeReport = Schema.decodeUnknownOption(Report);

/** A taken trace port makes the Daemon load its port diagnosis, so each start gets a free one. */
const freePort = (): number => {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => {} } });
  const { port } = server;
  server.stop(true);

  return port;
};

const reported = async (stderr: ReadableStream<Uint8Array>): Promise<ReadonlyArray<string>> => {
  const decoder = new TextDecoder();
  let text = "";

  for await (const chunk of stderr) {
    text += decoder.decode(chunk, { stream: true });

    for (const line of text.split("\n").slice(0, -1)) {
      const report = decodeReport(line);

      if (Option.isSome(report)) return report.value.polarisModules.paths;
    }
  }

  throw new Error(`The Daemon stopped before it reported its modules:\n${text}`);
};

/** The modules one start loads on an empty home; `bunArgs` go to Bun, before the Daemon's entry. */
export const startupModules = async (
  bunArgs: ReadonlyArray<string> = []
): Promise<ReadonlyArray<string>> => {
  const home = mkdtempSync(join(tmpdir(), "polaris-startup-"));
  const polarisHome = join(home, "polaris");
  mkdirSync(polarisHome);

  const child = Bun.spawn(
    [process.execPath, ...bunArgs, join(ROOT, "apps/daemon/src/main.ts"), "serve", "--foreground"],
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        USERPROFILE: home,
        SystemRoot: process.env.SystemRoot,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        POLARIS_HOME: polarisHome,
        POLARIS_DEBUG_MODULES: "paths",
        POLARIS_DEVELOPER_MODE: "off",
        POLARIS_GATEWAY_PORT: "0",
        POLARIS_TRACE_PORT: String(freePort()),
      },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      timeout: START_MS,
      killSignal: "SIGKILL",
    }
  );

  try {
    const root = realpathSync(ROOT);

    return (await reported(child.stderr)).map((path) => relative(root, path).split(sep).join("/"));
  } finally {
    child.kill("SIGTERM");
    await child.exited;
    rmSync(home, { recursive: true, force: true });
  }
};

type Limits = { readonly polaris: number; readonly dependencies: number };

export const countLoaded = (paths: ReadonlyArray<string>): Limits => {
  const dependencies = paths.filter(isDependency).length;

  return { polaris: paths.length - dependencies, dependencies };
};

export const isOver = (counts: Limits, limits: Limits): boolean =>
  counts.polaris > limits.polaris || counts.dependencies > limits.dependencies;

/** The limits a platform's start is held to; null on Windows until its count is recorded. */
export const limitsFor = (
  platform: NodeJS.Platform,
  entry: Limits & { readonly windows?: Limits }
): Limits | null => (platform === "win32" ? (entry.windows ?? null) : entry);

const main = async (args: ReadonlyArray<string>): Promise<number> => {
  const runs = args[0] === "--runs" ? Number(args[1]) : 1;

  if (!Number.isInteger(runs) || runs < 1) {
    console.error("Usage: bun tooling/imports/startup.ts [--runs <n>]");

    return 2;
  }

  const limits = limitsFor(process.platform, budget["daemon.serve"]);
  let over: ReadonlyArray<string> | undefined;

  for (let run = 0; run < runs; run++) {
    const paths = await startupModules();
    const counts = countLoaded(paths);
    console.log(
      `Loaded at start: polaris ${counts.polaris} / ${limits?.polaris ?? "no limit"}, dependencies ${counts.dependencies} / ${limits?.dependencies ?? "no limit"}`
    );

    if (limits === null) continue;

    if (isOver(counts, limits)) over = paths;
  }

  if (limits === null || over === undefined) return 0;
  const { parents } = await readGraph(ROOT, budget["daemon.serve"]);
  const hidden = over.filter((path) => !parents.has(path));
  console.log(
    `Over the limit in tooling/imports/budget.json. Loaded, but not in the static graph:\n${hidden.map((path) => `  ${path}`).join("\n")}`
  );
  console.log("Load work not needed at start on first use (apps/daemon/src/transport/lazy*.ts).");

  return 1;
};

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
