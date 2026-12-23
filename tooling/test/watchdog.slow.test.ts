import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const WATCHDOG = join(import.meta.dir, "watchdog.ts");

const REPO_NODE_MODULES = join(import.meta.dir, "../../node_modules");

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

/** The killed `pid` if it outlives 10 s, as `ps` shows it; it lingers until it is reaped. */
const survivor = async (pid: number) => {
  while (alive(pid)) await Bun.sleep(50);

  if (!alive(pid)) return null;

  const ps = Bun.spawnSync(["ps", "-o", "ppid=,pgid=,stat=,command=", "-p", String(pid)]);

  return `${pid}: ${ps.stdout.toString().trim()}`;
};

/** The stall the hung runs wait out: long enough that a slow start isn't one. */
const STALL_S = 10;

const suite = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "watchdog-"));

  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }

  return dir;
};

const watch = async (
  dir: string,
  stallSeconds = 1,
  githubActions = false,
  args: ReadonlyArray<string> = [],
  parallel = "1",
  extraEnv: Readonly<Record<string, string>> = {}
) => {
  const proc = Bun.spawn(["bun", WATCHDOG, ...args], {
    cwd: dir,
    env: {
      ...process.env,
      POLARIS_TEST_STALL_S: String(stallSeconds),
      GITHUB_ACTIONS: githubActions ? "true" : "",
      POLARIS_TEST_PARALLEL: parallel,
      POLARIS_TEAR_SEED: "1740",
      CLAUDECODE: "",
      AI_AGENT: "",
      CLAUDE_CODE_ENTRYPOINT: "",
      CURSOR_AGENT: "",
      GITHUB_STEP_SUMMARY: "",
      ...extraEnv,
    },
    stdout: "pipe",
    stderr: "pipe",
  });

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  return { code, output: stdout + stderr };
};

const PASSES = `import { test } from "bun:test";\ntest("adds", () => {});\n`;

describe("the test watchdog", () => {
  test("the CI default isolates two files even when they run on the same worker", async () => {
    const dir = suite({
      "a.test.ts": `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("leak global and environment", () => {
  Reflect.set(globalThis, "polarisFixtureLeak", true);
  process.env.POLARIS_FIXTURE_LEAK = "yes";
  writeFileSync("leaked", String(process.pid));
});`,
      "b.test.ts": `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
test("starts clean after the leak", () => {
  expect(readFileSync("leaked", "utf8")).toBe(String(process.pid));
  expect(Reflect.has(globalThis, "polarisFixtureLeak")).toBe(false);
  expect(process.env.POLARIS_FIXTURE_LEAK).toBeUndefined();
});`,
    });

    const { code, output } = await watch(dir, 30, true, ["./a.test.ts", "./b.test.ts"], "", {
      CI: "true",
    });

    expect(output).toContain("(pass) starts clean after the leak");
    expect(code).toBe(0);
  });

  // The file naming itself is covered line by line in stall.test.ts; these two use bun's real reporter.
  test("a hung test fails the run and names its file and the last result before it", async () => {
    const dir = suite({
      "a.test.ts": PASSES,
      "b.test.ts": `import { test } from "bun:test";\ntest("first", () => {});\ntest("hangs", () => new Promise(() => {}), 120_000);\n`,
    });

    const { code, output } = await watch(dir, STALL_S);

    expect(code).toBe(1);
    expect(output).toContain(`bun test stalled: no output for ${STALL_S}s, in b.test.ts`);
    expect(output).toContain("last result: (pass) first");
  }, 60_000);

  test("in a parallel run under GitHub Actions, a hung file is named, files that finished meanwhile are not, and its worker is killed", async () => {
    const dir = suite({
      "hangs.test.ts": `import { test } from "bun:test";\nimport { writeFileSync } from "node:fs";\ntest("first", () => writeFileSync("worker.pid", String(process.pid)));\ntest("hangs", () => new Promise(() => {}), 120_000);\n`,
      "slow.test.ts": `import { test } from "bun:test";\nfor (const n of [1, 2, 3]) test(\`slow \${n}\`, () => Bun.sleep(300));\n`,
    });

    const { code, output } = await watch(dir, STALL_S, true, ["--parallel=2"]);

    expect(code).toBe(1);
    expect(output).toContain(`bun test stalled: no output for ${STALL_S}s, in hangs.test.ts`);
    expect(output).toContain("last result: (pass) first");
    expect(output).toContain("(pass) slow 3");
    expect(output).not.toContain("slow.test.ts\n  last result");
    expect(output).not.toContain("polaris-test");
    expect(await survivor(Number(readFileSync(join(dir, "worker.pid"), "utf8")))).toBeNull();
  }, 60_000);

  test.skipIf(process.platform === "win32")(
    "the runner returns without killing a detached child that still holds its output pipes",
    async () => {
      const dir = suite({
        "detaches.test.ts": `import { test } from "bun:test";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
test("detaches a child", () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120_000)"], {
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
  });
  child.unref();
  writeFileSync("child.pid", String(child.pid));
});`,
      });

      const { code, output } = await watch(dir, 30);
      const pid = Number(readFileSync(join(dir, "child.pid"), "utf8"));

      try {
        expect(code).toBe(0);
        expect(output).toContain("(pass) detaches a child");
        expect(alive(pid)).toBe(true);
      } finally {
        if (alive(pid)) process.kill(pid, "SIGKILL");
      }
    },
    60_000
  );

  test.skipIf(process.platform === "win32")(
    "a test that kills its own run fails it and names the signal, its file and the last result",
    async () => {
      const dir = suite({
        "a.test.ts": PASSES,
        "b.test.ts": `import { test } from "bun:test";\ntest("first", () => {});\ntest("kills", async () => {\n  await Bun.sleep(0);\n  process.kill(0, "SIGKILL");\n  await new Promise(() => {});\n});\n`,
      });

      const { code, output } = await watch(dir, 30);

      expect(code).toBe(1);
      expect(output).toContain("bun test was killed by SIGKILL, last in b.test.ts");
      expect(output).toContain("last result: (pass) first");
    },
    60_000
  );

  test.each([
    ["passing", PASSES, 0],
    [
      "failing",
      `import { expect, test } from "bun:test";\ntest("no", () => expect(1).toBe(2));\n`,
      1,
    ],
  ])(
    "a %s run that finishes keeps bun's exit code and no stall report",
    async (_, body, exit) => {
      const { code, output } = await watch(suite({ "a.test.ts": body }), 30);

      expect(code).toBe(exit);
      expect(output).not.toContain("stalled");
    },
    60_000
  );

  test("uses the common timeout by default and permits an explicit timeout", async () => {
    const dir = suite({
      "a.test.ts": `import { test } from "bun:test";\ntest("finishes", () => Bun.sleep(5200));\n`,
    });

    expect((await watch(dir, 30)).code).toBe(0);
    expect((await watch(dir, 30, false, ["--timeout=20"])).code).toBe(1);
  }, 60_000);

  /** Each file waits for the other's flag, so the run passes only when both run at once. */
  const rendezvous = (mine: string, theirs: string, limitMs: number) =>
    `import { test } from "bun:test";\nimport { existsSync, writeFileSync } from "node:fs";\ntest("meets", async () => {\n  writeFileSync("${mine}", "");\n  while (!existsSync("${theirs}")) await Bun.sleep(20);\n}, ${limitMs});\n`;

  test.each([
    ["runs files in parallel", "2", 0, 30_000],
    ["runs files one at a time when set to 1", "1", 1, 2_000],
  ])(
    "with no scheduling flags, POLARIS_TEST_PARALLEL %s",
    async (_, parallel, exit, limitMs) => {
      const dir = suite({
        "a.test.ts": rendezvous("a.flag", "b.flag", limitMs),
        "b.test.ts": rendezvous("b.flag", "a.flag", limitMs),
      });

      const { code } = await watch(dir, 30, false, [], parallel);

      expect(code).toBe(exit);
    },
    60_000
  );

  /** A file whose one test is named after it, so the output shows which files ran. */
  const named = (file: string, ms = 0) =>
    `import { test } from "bun:test";\ntest("ran ${file}", () => Bun.sleep(${ms}));\n`;

  const TIERED = [
    "a.test.ts",
    "flow.test.ts",
    "w.test.ts",
    "slow.test.ts",
    "x.slow.test.ts",
    "sub/y.slow.test.tsx",
    "sub/z.test.ts",
    "drift.nightly.test.ts",
    "sub/drift.nightly.test.tsx",
    "sub/alt.spec.ts",
    "alt_test.ts",
  ];

  const SLOW = ["x.slow.test.ts", "sub/y.slow.test.tsx"];

  const NIGHTLY = ["drift.nightly.test.ts", "sub/drift.nightly.test.tsx"];

  const REGULAR = TIERED.filter((file) => !NIGHTLY.includes(file));

  const ran = (output: string) =>
    TIERED.filter((file) => output.includes(`(pass) ran ${file}`)).toSorted();

  test.each([
    ["fast", ["--tier=fast"], REGULAR.filter((file) => !SLOW.includes(file)), 2],
    ["slow", ["--tier=slow"], SLOW, 2],
    ["all", ["--tier=all"], REGULAR, 2],
    ["all, by default,", [], REGULAR, 2],
    ["nightly", ["--tier=nightly"], NIGHTLY, 0],
    [
      "nightly, within a path filter,",
      ["--tier=nightly", "sub"],
      ["sub/drift.nightly.test.tsx"],
      0,
    ],
    ["all, targeting a nightly file,", ["./drift.nightly.test.ts"], [], 1],
    ["slow, within a path filter,", ["--tier=slow", "sub"], ["sub/y.slow.test.tsx"], 1],
  ])(
    "the %s tier runs only its files",
    async (_, args, expected, skipped) => {
      const dir = suite(Object.fromEntries(TIERED.map((file) => [file, named(file)])));

      const { code, output } = await watch(dir, 30, false, args);

      expect(code).toBe(0);
      expect(ran(output)).toEqual(expected.toSorted());

      if (skipped === 0) expect(output).not.toContain("nightly test file(s)");
      else expect(output).toContain(`Skipped ${skipped} nightly test file(s)`);
    },
    60_000
  );

  test.each(["slow", "nightly"])(
    "the %s tier passes in a package without matching files",
    async (tier) => {
      const { code } = await watch(suite({ "a.test.ts": PASSES }), 30, false, [`--tier=${tier}`]);

      expect(code).toBe(0);
    },
    60_000
  );

  test("an unknown tier fails the run", async () => {
    const { code, output } = await watch(suite({ "a.test.ts": PASSES }), 30, false, [
      "--tier=quick",
    ]);

    expect(code).not.toBe(0);
    expect(output).toContain("--tier must be fast, slow, nightly or all");
  }, 60_000);

  test("a fast file over its 2 s budget is listed, also in the GitHub job summary, and the run still passes", async () => {
    const dir = suite({
      "over.test.ts": named("over.test.ts", 2200),
      "exempt.slow.test.ts": named("exempt.slow.test.ts", 2200),
    });

    const summary = join(dir, "summary.md");

    writeFileSync(summary, "");

    const { code, output } = await watch(dir, 30, false, ["--tier=all"], "2", {
      GITHUB_STEP_SUMMARY: summary,
    });

    const listed = output.slice(output.indexOf("over the 2.0 s budget"));

    expect(code).toBe(0);
    expect(listed).toContain("over.test.ts");
    expect(listed).not.toContain("exempt.slow.test.ts");
    expect(readFileSync(summary, "utf8")).toMatch(/\| `[^`]*over\.test\.ts` \| \d+\.\d s \|/);
  }, 60_000);

  test("a package without a bunfig gets isolated homes, including Bun subprocesses with implicit env", async () => {
    const dir = suite({
      "home.test.ts": `import { test } from "bun:test";
import { writeFileSync } from "node:fs";
test("home", () => {
  writeFileSync("home.txt", process.env.POLARIS_HOME ?? "");
  const child = Bun.spawnSync([process.execPath, "-e", "console.log(process.env.HOME)"]);
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());
  writeFileSync("child-home.txt", child.stdout.toString().trim());
});`,
    });

    const callerHome = join(dir, "real-home");

    const { code } = await watch(dir, 30, false, [], "1", {
      HOME: callerHome,
      POLARIS_HOME: callerHome,
    });

    const home = readFileSync(join(dir, "home.txt"), "utf8");
    const childHome = readFileSync(join(dir, "child-home.txt"), "utf8");

    expect(code).toBe(0);
    expect(home).toMatch(/polaris-test-run-[^/\\]+[/\\]polaris-home$/);
    expect(childHome).toMatch(/polaris-test-env-[^/\\]+$/);
  }, 60_000);

  const tearSuite = (files: Record<string, string>) => {
    const dir = suite(files);

    symlinkSync(REPO_NODE_MODULES, join(dir, "node_modules"), "junction");

    return dir;
  };

  const tearModel = (id: string, checkBody: string, openBody = "({ n: 0 })") =>
    `import { choice, expect, host, knownBug, test } from "@anomaly/tear/mbt";
const h = host<{ n: number }, { op: "inc" }, number, number>({
  open: () => ${openBody},
  act: (app) => ++app.n,
  observe: (app) => app.n,
});
export default test<{ op: "inc" }, { n: number }, { h: typeof h }>({
  id: ${JSON.stringify(id)},
  maxSteps: 3,
  hosts: { h },
  state: () => ({ n: 0 }),
  choices: () => [choice({ op: "inc" })],
  act: (w, a) => { w.state.n += 1; w.hosts.h.send(a); },
  check: (w) => { ${checkBody} },
});
`;

  test("*.tear.ts runs in slow and all tiers, skips fast and nightly tiers, and passes on knownBug", async () => {
    const dir = tearSuite({
      "fast.test.ts": PASSES,
      "ok.tear.ts": tearModel("ok-model", 'expect(w.snapshots.h, "count").toEqual(w.state.n);'),
      "masked.tear.ts": tearModel(
        "masked-model",
        'if (w.snapshots.h >= 2) knownBug("example-bug", { issue: "ENG-1441" });'
      ),
    });

    const env = { POLARIS_TEAR_RUNS: "10" };

    for (const args of [["--tier=fast"], ["--tier=nightly"], ["--bun-only"]]) {
      const skipped = await watch(dir, 30, false, args, "1", env);

      expect(skipped.code).toBe(0);
      expect(skipped.output).not.toContain("ok-model");
      expect(skipped.output).not.toContain("masked-model");
    }

    const slow = await watch(dir, 30, false, ["--tier=slow"], "1", env);

    expect(slow.code).toBe(0);
    expect(slow.output).toContain("PASS test ok-model");
    expect(slow.output).toContain("PASS (masked) test masked-model");

    const all = await watch(dir, 30, false, ["--tier=all"], "1", env);

    expect(all.code).toBe(0);
    expect(all.output).toContain("PASS test ok-model");
    expect(all.output).toContain("PASS (masked) test masked-model");
  }, 60_000);

  test("a failing *.tear.ts fails the slow tier even when bun tests pass", async () => {
    const dir = tearSuite({
      "ok.test.ts": PASSES,
      "broken.tear.ts": tearModel(
        "broken-model",
        'expect(w.snapshots.h, "always-zero").toEqual(0);'
      ),
    });

    const { code, output } = await watch(dir, 30, false, ["--tier=all"], "1", {
      POLARIS_TEAR_RUNS: "10",
    });

    expect(code).toBe(1);
    expect(output).toContain("FAIL test broken-model");
    expect(output).toContain("always-zero");
  }, 60_000);

  test("--shard splits *.tear.ts files across shards and isolates POLARIS_HOME", async () => {
    const dir = tearSuite({
      "a.tear.ts": tearModel(
        "shard-a",
        'expect(w.snapshots.h, "count").toEqual(w.state.n);',
        '(() => { require("node:fs").writeFileSync("tear-home.txt", process.env.POLARIS_HOME ?? ""); return { n: 0 }; })()'
      ),
      "b.tear.ts": tearModel("shard-b", 'expect(w.snapshots.h, "count").toEqual(w.state.n);'),
    });

    const callerHome = join(dir, "real-home");
    const env = { POLARIS_TEAR_RUNS: "5", POLARIS_HOME: callerHome };

    const s1 = await watch(dir, 30, false, ["--tier=slow", "--shard=1/2"], "1", env);

    expect(s1.code).toBe(0);
    expect(s1.output).toContain("PASS test shard-a");
    expect(s1.output).not.toContain("shard-b");

    const home = readFileSync(join(dir, "tear-home.txt"), "utf8");

    expect(home).not.toBe(callerHome);
    expect(home).toMatch(/polaris-tear-run-[^/\\]+[/\\]polaris-home$/);

    const s2 = await watch(dir, 30, false, ["--tier=slow", "--shard=2/2"], "1", env);

    expect(s2.code).toBe(0);
    expect(s2.output).toContain("PASS test shard-b");
    expect(s2.output).not.toContain("shard-a");

    // Naming the one model: the shard without it runs nothing and passes, the other runs it.
    const empty = await watch(dir, 30, false, ["--shard=2/2", "a.tear.ts"], "1", env);

    expect(empty.code, empty.output).toBe(0);
    expect(empty.output).not.toContain("PASS test shard-a");

    const fast = await watch(dir, 30, false, ["--tier=fast", "--shard=2/2", "a.tear.ts"], "1", env);

    expect(fast.code, fast.output).toBe(1);
    expect(fast.output).toContain("would run 0 trials");
  }, 60_000);

  test("a hung *.tear.ts trips the stall watchdog and exits non-zero", async () => {
    const dir = tearSuite({
      "hang.tear.ts": `import { choice, host, test } from "@anomaly/tear/mbt";
const h = host<{ n: number }, { op: "hang" }, number, number>({
  open: () => ({ n: 0 }),
  act: () => new Promise<number>(() => {}),
  observe: (app) => app.n,
});
export default test<{ op: "hang" }, undefined, { h: typeof h }>({
  id: "hang-model",
  maxSteps: 2,
  hosts: { h },
  choices: () => [choice({ op: "hang" })],
  act: (w, a) => { w.hosts.h.send(a); },
});
`,
    });

    const { code, output } = await watch(dir, 1, false, ["--tier=slow"], "1", {
      POLARIS_TEAR_RUNS: "5",
      TEAR_CALL_TIMEOUT_MS: "15000",
    });

    expect(code).toBe(1);
    expect(output).toContain("tear test stalled: no output for 1s, in hang.tear.ts");
  }, 60_000);

  test("a scheduled *.tear.ts fails in its automatic --schedule random pass and its replay token reproduces with --twice", async () => {
    const dir = tearSuite({
      "race.tear.ts": `import { TaskHostScheduler } from "@anomaly/tear/host";
import { choice, expect, host, test } from "@anomaly/tear/mbt";

class OrderApp {
  readonly sched = new TaskHostScheduler();
  order = "";
  async run() {
    this.order = "";
    const a = this.sched.defer("first", () => { this.order += "A"; });
    const b = this.sched.defer("second", () => { this.order += "B"; });
    await this.sched.run(() => Promise.all([a, b]));
    return this.order;
  }
}

const h = host<OrderApp, { op: "go" }, string, string>({
  open: () => new OrderApp(),
  act: (app) => app.run(),
  scheduler: (app) => app.sched,
  observe: (app) => app.order,
});

export default test<{ op: "go" }, undefined, { h: typeof h }>({
  id: "scheduled-order",
  maxSteps: 3,
  hosts: { h },
  choices: () => [choice({ op: "go" })],
  act: (w, a) => { w.hosts.h.send(a); },
  check: (w) => {
    if (w.step > 0) expect(w.snapshots.h, "fifo-only").toEqual("AB");
  },
});
`,
    });

    const { code, output } = await watch(dir, 30, false, ["--tier=slow"], "1", {
      POLARIS_TEAR_RUNS: "20",
    });

    expect(code).toBe(1);
    expect(output).toContain("PASS test scheduled-order");
    expect(output).toContain("==> tear --schedule random (1 model test)");
    expect(output).toContain("FAIL test scheduled-order");
    expect(output).toContain("fifo-only");

    const token = /--replay (tpbt1_\S+)/.exec(output)?.[1];

    expect(token).toBeTruthy();

    const replay = Bun.spawnSync(
      [
        "bunx",
        "tear",
        "test",
        "race.tear.ts",
        "--test",
        "scheduled-order",
        "--replay",
        token!,
        "--twice",
      ],
      { cwd: dir, stdout: "pipe", stderr: "pipe" }
    );

    const replayOutput = replay.stdout.toString() + replay.stderr.toString();

    expect(replay.exitCode).toBe(1);
    expect(replayOutput).toContain("reproduced the failure");
    expect(replayOutput).not.toContain("diverged");
  }, 60_000);
});
