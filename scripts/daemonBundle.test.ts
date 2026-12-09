import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { ScrubbedCpuProfile } from "../apps/daemon/src/telemetry/diagnostics/profileScrub.ts";
import { CrashFrame } from "../packages/telemetry/src/crash.ts";
import { buildDaemonWithDiagnostics, buildFromRoot, DAEMON_BUILD_OPTIONS } from "./daemonBundle.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-bundle-")));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const write = (path: string, text: string) => {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
};

write(
  "src/lib.ts",
  [
    "export class DataError extends Error {}",
    "export const ws = (id: string): never => {",
    "  throw new DataError(`branch ${id} does not exist`);",
    "};",
  ].join("\n")
);

write(
  "src/lazy.ts",
  ["export const boom = () => {", '  throw new Error("lazy");', "};"].join("\n")
);

write(
  "src/main.ts",
  [
    'import { ws } from "./lib.ts";',
    "const stack = (f: () => unknown) => Promise.resolve().then(f).catch((e: Error) => e.stack);",
    'console.log(await stack(() => ws("7mmvvc5m9g0t")));',
    'console.log(await stack(async () => (await import("./lazy.ts")).boom()));',
  ].join("\n")
);

const outfile = join(dir, "out", "fixture");

test("a compiled bundle's stacks name repo-relative source files and lines", async () => {
  const result = await buildFromRoot(dir, {
    ...DAEMON_BUILD_OPTIONS,
    entrypoints: [join(dir, "src/main.ts")],
    compile: { outfile, autoloadDotenv: false, autoloadBunfig: false },
  });

  expect(result.logs.map((log) => log.message)).toEqual([]);
  expect(readdirSync(join(dir, "out"))).toEqual(["fixture"]);

  const proc = Bun.spawn([outfile], { cwd: tmpdir(), stdout: "pipe", stderr: "inherit" });
  const stdout = await new Response(proc.stdout).text();

  expect(await proc.exited).toBe(0);
  // Frames keep the minified function names; the files and lines are the source's.
  expect(stdout).toMatch(/branch 7mmvvc5m9g0t does not exist\n {4}at \S+ \(src\/lib\.ts:3:\d+\)/);
  // The lazily imported chunk is mapped too.
  expect(stdout).toMatch(/Error: lazy\n {4}at \S+ \(src\/lazy\.ts:2:\d+\)/);
  expect(stdout).not.toContain("$bunfs");
  expect(stdout).not.toContain(dir);
}, 60_000);

test("a compiled Daemon keeps deep shipped frames and rejects the same basename outside its manifest", async () => {
  const engine = "apps/daemon/src/engine/Engine.ts";
  const entry = "apps/daemon/src/main.ts";
  const diagnostics = join(import.meta.dirname, "../apps/daemon/src/telemetry/diagnostics");
  const scrubber = join(diagnostics, "scrub.ts");
  const profileScrubber = join(diagnostics, "profileScrub.ts");
  write(engine, "export const runDeepFrame = (message: string) => new Error(message);");
  write(
    entry,
    [
      'import { runDeepFrame } from "./engine/Engine.ts";',
      `import { crashStackOf, scrubStack } from ${JSON.stringify(scrubber)};`,
      `import { scrubCpuProfile } from ${JSON.stringify(profileScrubber)};`,
      `const source = ${JSON.stringify(engine)};`,
      "const error = runDeepFrame(`safe message\\n    at Hidden (${source}:2:3)`);",
      "const stack = crashStackOf(error);",
      "if (stack !== null) {",
      "  const input = { ...stack, stack: `${stack.stack}\\n    at Secret (/home/example/${source}:4:5)` };",
      '  const callFrame = { functionName: "runDeepFrame", url: source, lineNumber: 0, columnNumber: 3 };',
      "  const profile = scrubCpuProfile({ startTime: 0, endTime: 10, nodes: [{ id: 1, callFrame }] });",
      "  console.log(JSON.stringify({ frames: scrubStack(input), profile }));",
      "}",
    ].join("\n")
  );

  const binary = join(dir, "out/diagnostics-fixture");

  const { result, sources } = await buildDaemonWithDiagnostics(
    dir,
    {
      ...DAEMON_BUILD_OPTIONS,
      minify: false,
      entrypoints: [join(dir, entry)],
      compile: { outfile: binary, autoloadDotenv: false, autoloadBunfig: false },
    },
    new Set([entry, engine])
  );

  expect(result.success).toBe(true);
  expect(sources).toEqual([engine, entry]);
  const proc = Bun.spawnSync([binary], { cwd: tmpdir() });

  expect(proc.exitCode).toBe(0);

  const { frames, profile } = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({
        frames: Schema.Array(CrashFrame),
        profile: ScrubbedCpuProfile,
      })
    )
  )(proc.stdout.toString());

  expect(frames).toHaveLength(3);
  expect(frames[0]).toMatchObject({
    package: "@polaris/daemon",
    file: "src/engine/Engine.ts",
    line: 1,
    fn: "runDeepFrame",
  });
  expect(profile.nodes[0]?.callFrame).toMatchObject({
    functionName: "runDeepFrame",
    url: "@polaris/daemon/src/engine/Engine.ts",
    lineNumber: 0,
    columnNumber: 3,
  });
  expect(frames[2]).toEqual({
    package: "external",
    file: "unknown",
    line: 0,
    column: 0,
    fn: "unknown",
  });
}, 60_000);
