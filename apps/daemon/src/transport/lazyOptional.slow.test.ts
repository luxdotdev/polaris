import { expect, test } from "bun:test";
import { join } from "node:path";
import { newTempDir, removeTempDirSettled } from "../platform/tempDir.testing.ts";

const isolated = async (mode: string) => {
  const home = newTempDir("polaris-lazy-optional-");

  try {
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "lazyOptional.testing.ts"), mode],
      {
        env: { ...process.env, POLARIS_HOME: home, POLARIS_BENCH_HARNESS: "1" },
        stdout: "pipe",
        stderr: "pipe",
      }
    );

    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    expect({ code, stderr, stdout }).toMatchObject({ code: 0 });
  } finally {
    await removeTempDirSettled(home);
  }
};

test(
  "empty Daemon startup keeps Data, Traces, profiles, push encryption, decoders, the Reviewer, the Usage index, the accept handlers, computer use and Origins out of the implementation graph",
  () => isolated("empty"),
  60_000
);

test(
  "concurrent first Data requests share source changes through MCP services and Client RPCs",
  () => isolated("data"),
  60_000
);

test(
  "a trace receiver can activate on its first request after restart and reject a revoked endpoint",
  () => isolated("traces"),
  60_000
);

test(
  "a migration checkout activates Data at its first Turn without a Client request",
  () => isolated("migrations"),
  60_000
);

test(
  "existing Data storage recovers unfinished writes before any first-use request",
  () => isolated("recovery"),
  60_000
);

test(
  "computer use loads with its first request after start, with the always-allowed apps saved before it",
  () => isolated("computer-use"),
  60_000
);

test.each([
  ["a git.blame request", "origins-rpc"],
  ["an after-checkpoint", "origins-checkpoint"],
  ["the MCP origins tool", "origins-mcp"],
])("Origins loads with %s after start and answers", (_, mode) => isolated(mode), 30000);

test(
  "a Host with no Share store loads no Share implementation until the first mute, and a restart keeps it",
  () => isolated("shares"),
  60_000
);

test(
  "a terminal outside registered Workspaces does not initialize the trace runtime or store",
  () => isolated("unregistered-terminal"),
  60_000
);
