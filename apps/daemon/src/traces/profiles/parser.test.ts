import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { parseProfile } from "./parser.ts";

import { sampled } from "./parser.testing.ts";

test("sample weights produce self and inclusive totals, drop (root), merge adjacent frames and preserve hot-path table indices", () => {
  const parsed = parseProfile(JSON.stringify(sampled()), "/checkout");
  expect(parsed.hotFunctions).toEqual([
    { name: "caller", file: join("src", "main.ts"), line: 10, selfMs: 1, totalMs: 6 },
    { name: "leaf", file: join("src", "leaf.ts"), line: 20, selfMs: 5, totalMs: 5 },
    { name: "other", file: "node:internal", line: 1, selfMs: 4, totalMs: 4 },
  ]);
  expect(parsed.hotPath).toEqual([0, 1]);
  expect(parsed.nodes).toEqual([
    { parent: null, functionIndex: 0, startMs: 0, durationMs: 6 },
    { parent: 0, functionIndex: 1, startMs: 0, durationMs: 5 },
    { parent: null, functionIndex: 2, startMs: 6, durationMs: 4 },
  ]);
});

test("recursive appearances of a function count inclusive samples once and count self only at the sampled leaf", () => {
  const cpu = sampled();
  cpu.nodes[3]!.callFrame = cpu.nodes[1]!.callFrame;
  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");
  expect(parsed.hotFunctions.find((f) => f.name === "caller")).toEqual({
    name: "caller",
    file: join("src", "main.ts"),
    line: 10,
    selfMs: 6,
    totalMs: 6,
  });
});

for (const reversed of [false, true])
  test(`ancestry depth allows 256 frames and refuses 257 (reversed nodes: ${reversed})`, () => {
    const profile = (depth: number) => {
      const nodes = Array.from({ length: depth }, (_, id) => ({
        id,
        callFrame: { functionName: `frame${id}`, url: "", lineNumber: -1 },
        children: id + 1 < depth ? [id + 1] : [],
      }));

      return JSON.stringify({
        startTime: 0,
        endTime: 1000,
        nodes: reversed ? nodes.reverse() : nodes,
        samples: [depth - 1],
        timeDeltas: [1000],
      });
    };

    const parsed = parseProfile(profile(256), "/checkout");
    expect(parsed.hotPath.map((i) => parsed.hotFunctions[i]!.name)).toEqual(
      Array.from({ length: 256 }, (_, i) => `frame${i}`)
    );
    expect(() => parseProfile(profile(257), "/checkout")).toThrow();
  });

test("equal-weight hot paths break ties by sample node ID, not sample order", () => {
  const cpu = { ...sampled(), samples: [4, 3], timeDeltas: [5000, 5000] };
  const { hotFunctions, hotPath } = parseProfile(JSON.stringify(cpu), "/checkout");

  expect(hotPath.map((i) => hotFunctions[i]!.name)).toEqual(["other"]);
});

test("malformed sample ids, negative time, cycles, duplicate parents and out-of-window durations are refused", () => {
  const invalid = [
    { ...sampled(), samples: [123, 4, 2, 3] },
    { ...sampled(), timeDeltas: [-1, 3000, 1000, 4000] },
    { ...sampled(), timeDeltas: [2000, -3000, 1000, 4000] },
    { ...sampled(), timeDeltas: [12000, -2000, 0, 0] },
    { ...sampled(), timeDeltas: [2000] },
    { ...sampled(), endTime: 2000 },
    { ...sampled(), nodes: [...sampled().nodes, sampled().nodes[0]] },
  ];

  const cycle = sampled();
  cycle.nodes[3]!.children = [1];
  invalid.push(cycle);
  const duplicate = sampled();
  duplicate.nodes[2]!.children = [4];
  invalid.push(duplicate);

  for (const cpu of invalid) expect(() => parseProfile(JSON.stringify(cpu), "/checkout")).toThrow();
});

test("the hot path aggregates nonadjacent samples of the same stack instead of picking the longest contiguous frame", () => {
  const cpu = { ...sampled(), samples: [4, 3, 4], timeDeltas: [3000, 4000, 3000] };
  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");
  expect(parsed.hotPath.map((i) => parsed.hotFunctions[i]!.name)).toEqual(["caller", "leaf"]);
});

for (const { samples, timeDeltas } of [
  { samples: [2, 4, 3], timeDeltas: [4000, -1000, 5000] },
  { samples: [3, 4, 2], timeDeltas: [8000, -5000, 1000] },
  { samples: [4, 3, 2, 4], timeDeltas: [3000, 5000, -4000, -1000] },
])
  test(`out-of-order Node samples retain timestamps and weights (${samples.join(",")})`, () => {
    const cpu = {
      ...sampled(),
      startTime: 0,
      endTime: 10_000,
      samples,
      timeDeltas,
    };

    const parsed = parseProfile(JSON.stringify(cpu), "/checkout");

    expect(
      parsed.hotFunctions.map(({ name, selfMs, totalMs }) => ({ name, selfMs, totalMs }))
    ).toEqual([
      { name: "other", selfMs: 4, totalMs: 4 },
      { name: "caller", selfMs: 1, totalMs: 4 },
      { name: "leaf", selfMs: 3, totalMs: 3 },
    ]);
    expect(parsed).toEqual(
      parseProfile(
        JSON.stringify({ ...cpu, samples: [4, 2, 3], timeDeltas: [3000, 1000, 4000] }),
        "/checkout"
      )
    );
  });

test("parsed profile locations and labels redact credential-bearing URLs before reaching tools", () => {
  const cpu = sampled();
  cpu.nodes[3]!.callFrame.url = "https://user:private@host/script.js?token=private";
  cpu.nodes[3]!.callFrame.functionName = "Bearer abc-private";
  const output = JSON.stringify(parseProfile(JSON.stringify(cpu), "/checkout"));
  expect(output).not.toContain("private");
  expect(output).toContain("[redacted]");
});

test("Bun runtime pseudo-files remain unresolved instead of becoming clickable project locations", () => {
  const cpu = sampled();
  cpu.nodes[3]!.callFrame.url = "bun:main";
  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");
  expect(parsed.hotFunctions.find((f) => f.name === "leaf")).toMatchObject({
    file: null,
    line: null,
    selfMs: 5,
  });
});

test("a long gap between Bun samples counts as idle, not as the next frame's time", () => {
  const cpu = sampled();
  // Ten 1 ms samples in caller, a 1.5 s wait, then one leaf sample carrying the whole gap.
  const busy = Array.from({ length: 10 }, () => 1000);
  cpu.endTime = cpu.startTime + 1_511_000;
  cpu.samples = [...busy.map(() => 2), 4];
  cpu.timeDeltas = [...busy, 1_501_000];

  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");
  const fn = (name: string) => parsed.hotFunctions.find((f) => f.name === name);

  expect(fn("(idle)")).toMatchObject({ selfMs: 1500, totalMs: 1500 });
  expect(fn("leaf")).toMatchObject({ selfMs: 1, totalMs: 1 });
  expect(fn("caller")).toMatchObject({ selfMs: 10, totalMs: 11 });
  // The idle stretch sits on the wall clock between the two: 10 ms in, 1.5 s long.
  const idle = parsed.hotFunctions.indexOf(fn("(idle)")!);
  expect(parsed.nodes.find((n) => n.functionIndex === idle)).toMatchObject({
    parent: null,
    startMs: 10,
    durationMs: 1500,
  });
});

test("steady samples, even long runs of one blocking call, keep all their time", () => {
  const cpu = sampled();
  const blocking = Array.from({ length: 800 }, () => 1250);
  cpu.endTime = cpu.startTime + 1_000_000;
  cpu.samples = blocking.map(() => 3);
  cpu.timeDeltas = blocking;

  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");

  expect(parsed.hotFunctions.find((f) => f.name === "(idle)")).toBeUndefined();
  expect(parsed.hotFunctions.find((f) => f.name === "other")?.selfMs).toBe(1000);
});

test.each([
  { columns: "match", rootColumn: 25, rows: [{ name: "bind", selfMs: 3, totalMs: 10 }] },
  {
    columns: "differ",
    rootColumn: 29,
    rows: [
      { name: "(anonymous in bind)", selfMs: 3, totalMs: 10 },
      { name: "bind", selfMs: 0, totalMs: 6 },
    ],
  },
  {
    columns: "missing at the root",
    rootColumn: undefined,
    rows: [
      { name: "(anonymous in bind)", selfMs: 3, totalMs: 10 },
      { name: "bind", selfMs: 0, totalMs: 6 },
    ],
  },
])(
  "the anonymous body only merges when the root column matches: $columns",
  ({ rootColumn, rows }) => {
    const receiver = pathToFileURL(resolve("/checkout/src/receiver.ts")).href;

    const cpu = {
      startTime: 0,
      endTime: 10_000,
      nodes: [
        { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2, 4] },
        // Resumed async frame appears before the named wrapper to verify node-order independence.
        {
          id: 2,
          callFrame: {
            functionName: "(anonymous)",
            url: receiver,
            lineNumber: 61,
            columnNumber: rootColumn,
          },
          children: [3],
        },
        { id: 3, callFrame: { functionName: "work", url: receiver, lineNumber: 80 } },
        {
          id: 4,
          callFrame: { functionName: "bind", url: receiver, lineNumber: 61, columnNumber: 13 },
          children: [5],
        },
        {
          id: 5,
          callFrame: { functionName: "", url: receiver, lineNumber: 61, columnNumber: 25 },
          children: [6],
        },
        { id: 6, callFrame: { functionName: "work", url: receiver, lineNumber: 80 } },
      ],
      samples: [3, 6, 5],
      timeDeltas: [4000, 3000, 3000],
    };

    const parsed = parseProfile(JSON.stringify(cpu), "/checkout");

    expect(parsed.hotFunctions.filter((f) => f.line === 62)).toEqual(
      rows.map((row) => ({ ...row, file: join("src", "receiver.ts"), line: 62 }))
    );
    expect(parsed.hotFunctions.find((f) => f.name === "work")).toEqual({
      name: "work",
      file: join("src", "receiver.ts"),
      line: 81,
      selfMs: 7,
      totalMs: 7,
    });
  }
);

test("two named functions on one line stay separate and do not absorb an anonymous frame on that line", () => {
  const file = pathToFileURL(resolve("/checkout/src/minified.ts")).href;

  const cpu = {
    startTime: 0,
    endTime: 9000,
    nodes: [
      { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2, 3] },
      { id: 2, callFrame: { functionName: "first", url: file, lineNumber: 0 }, children: [4] },
      { id: 3, callFrame: { functionName: "second", url: file, lineNumber: 0 } },
      { id: 4, callFrame: { functionName: "", url: file, lineNumber: 0 } },
    ],
    samples: [2, 3, 4],
    timeDeltas: [3000, 3000, 3000],
  };

  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");
  const names = parsed.hotFunctions.map((f) => f.name);

  expect(names).toContain("first");
  expect(names).toContain("second");
  expect(names).toContain("(anonymous in first)");
});

test("remaining anonymous frames take their nearest named caller by sample weight, preferring file-backed callers", () => {
  const listener = pathToFileURL(resolve("/checkout/src/listener.ts")).href;
  const receiver = pathToFileURL(resolve("/checkout/src/receiver.ts")).href;

  const cpu = {
    startTime: 0,
    endTime: 26_000,
    nodes: [
      {
        id: 1,
        callFrame: { functionName: "(root)", url: "", lineNumber: -1 },
        children: [2, 5, 7, 9, 11, 13, 15],
      },
      // command -> Promise (native) -> anonymous executor: skips native Promise to pick command.
      {
        id: 2,
        callFrame: { functionName: "command", url: listener, lineNumber: 17 },
        children: [3],
      },
      { id: 3, callFrame: { functionName: "Promise", url: "", lineNumber: 0 }, children: [4] },
      { id: 4, callFrame: { functionName: "", url: listener, lineNumber: 18 } },
      // Shared anonymous callback called by alpha (2 ms) and beta (6 ms): beta wins by weight.
      { id: 5, callFrame: { functionName: "alpha", url: receiver, lineNumber: 9 }, children: [6] },
      { id: 6, callFrame: { functionName: "", url: receiver, lineNumber: 40 } },
      { id: 7, callFrame: { functionName: "beta", url: receiver, lineNumber: 19 }, children: [8] },
      { id: 8, callFrame: { functionName: "", url: receiver, lineNumber: 40 } },
      // Tie-break: zeta (3 ms) vs aardvark (3 ms) picks aardvark lexicographically.
      { id: 9, callFrame: { functionName: "zeta", url: receiver, lineNumber: 29 }, children: [10] },
      { id: 10, callFrame: { functionName: "", url: receiver, lineNumber: 50 } },
      {
        id: 11,
        callFrame: { functionName: "aardvark", url: receiver, lineNumber: 31 },
        children: [12],
      },
      { id: 12, callFrame: { functionName: "", url: receiver, lineNumber: 50 } },
      // Nested anonymous frames under a merged async-resume frame both inherit bind.
      {
        id: 13,
        callFrame: { functionName: "bind", url: receiver, lineNumber: 61, columnNumber: 13 },
        children: [14],
      },
      { id: 14, callFrame: { functionName: "", url: receiver, lineNumber: 61, columnNumber: 25 } },
      {
        id: 15,
        callFrame: { functionName: "", url: receiver, lineNumber: 61, columnNumber: 25 },
        children: [16],
      },
      { id: 16, callFrame: { functionName: "", url: receiver, lineNumber: 70 }, children: [17] },
      { id: 17, callFrame: { functionName: "", url: receiver, lineNumber: 75 } },
      // Root-level anonymous callback under (module) has no named function caller and stays (anonymous).
      {
        id: 18,
        callFrame: { functionName: "(module)", url: receiver, lineNumber: 0 },
        children: [19],
      },
      { id: 19, callFrame: { functionName: "", url: receiver, lineNumber: 89 } },
      // Native-only caller falls back to the native function name when no file-backed ancestor exists.
      { id: 20, callFrame: { functionName: "Promise", url: "", lineNumber: 0 }, children: [21] },
      { id: 21, callFrame: { functionName: "", url: listener, lineNumber: 29 } },
    ],
    samples: [4, 6, 8, 10, 12, 17, 19, 21],
    timeDeltas: [4000, 2000, 6000, 3000, 3000, 4000, 2000, 2000],
  };

  cpu.nodes[0]!.children = [2, 5, 7, 9, 11, 13, 15, 18, 20];

  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");

  const atLine = (file: string, line: number) =>
    parsed.hotFunctions.find((f) => f.file === file && f.line === line)?.name;

  expect(atLine(join("src", "listener.ts"), 19)).toBe("(anonymous in command)");
  expect(atLine(join("src", "receiver.ts"), 41)).toBe("(anonymous in beta)");
  expect(atLine(join("src", "receiver.ts"), 51)).toBe("(anonymous in aardvark)");
  expect(atLine(join("src", "receiver.ts"), 71)).toBe("(anonymous in bind)");
  expect(atLine(join("src", "receiver.ts"), 76)).toBe("(anonymous in bind)");
  expect(atLine(join("src", "receiver.ts"), 90)).toBe("(anonymous)");
  expect(atLine(join("src", "listener.ts"), 30)).toBe("(anonymous in Promise)");
});

test("dropping (root) keeps (idle), (program) and (garbage collector) and handles direct (root) samples", () => {
  const cpu = {
    startTime: 0,
    endTime: 1_515_000,
    nodes: [
      { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2, 3] },
      { id: 2, callFrame: { functionName: "(program)", url: "", lineNumber: -1 } },
      { id: 3, callFrame: { functionName: "(garbage collector)", url: "", lineNumber: -1 } },
    ],
    samples: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 3],
    timeDeltas: [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 4000, 1_501_000],
  };

  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");
  const byName = (name: string) => parsed.hotFunctions.find((f) => f.name === name);

  expect(byName("(root)")).toBeUndefined();
  expect(byName("(idle)")).toMatchObject({ selfMs: 1500, totalMs: 1500 });
  expect(byName("(program)")).toMatchObject({ selfMs: 10, totalMs: 10 });
  expect(byName("(garbage collector)")).toMatchObject({ selfMs: 1, totalMs: 1 });
  expect(parsed.nodes.every((n) => n.parent === null)).toBe(true);
});

test("runtime frames in node: modules keep separate entries per line and expose ProfileFunction.line", () => {
  const cpu = {
    startTime: 0,
    endTime: 9000,
    nodes: [
      {
        id: 1,
        callFrame: { functionName: "(root)", url: "", lineNumber: -1 },
        children: [2, 3, 4],
      },
      { id: 2, callFrame: { functionName: "spawn", url: "node:child_process", lineNumber: 50 } },
      { id: 3, callFrame: { functionName: "spawn", url: "node:child_process", lineNumber: 210 } },
      { id: 4, callFrame: { functionName: "spawn", url: "", lineNumber: -1 } },
    ],
    samples: [2, 3, 4],
    timeDeltas: [3000, 4000, 2000],
  };

  const parsed = parseProfile(JSON.stringify(cpu), "/checkout");

  expect(parsed.hotFunctions).toEqual([
    { name: "spawn", file: "node:child_process", line: 211, selfMs: 4, totalMs: 4 },
    { name: "spawn", file: "node:child_process", line: 51, selfMs: 3, totalMs: 3 },
    { name: "spawn", file: null, line: null, selfMs: 2, totalMs: 2 },
  ]);
});

const rawBunProfile = (dir: string, source: string) => {
  const script = join(dir, "sample.ts");
  writeFileSync(script, source);

  const run = Bun.spawnSync([process.execPath, "--cpu-prof", `--cpu-prof-dir=${dir}`, script], {
    stdout: "pipe",
    stderr: "pipe",
  });

  expect(run.exitCode).toBe(0);
  const artifact = readdirSync(dir).find((name) => name.endsWith(".cpuprofile"));
  expect(artifact).toMatch(/\.cpuprofile$/);

  return readFileSync(join(dir, artifact!), "utf8");
};

for (const { kind, column } of [
  { kind: "setTimeout", column: 43 },
  { kind: ".then", column: 62 },
])
  test(`Bun profile keeps a standalone ${kind} callback off the same-line named function's totals and hot path`, () => {
    // Reduced from Bun profiles of two same-line callbacks; their stacks and columns are retained.
    const checkout = resolve("/checkout");
    const url = pathToFileURL(join(checkout, "sample.ts")).href;

    const raw = {
      startTime: 0,
      endTime: 18_000,
      nodes: [
        { id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 }, children: [2, 5] },
        {
          id: 2,
          callFrame: { functionName: "(module)", url, lineNumber: 0, columnNumber: 0 },
          children: [3],
        },
        {
          id: 3,
          callFrame: { functionName: "schedule", url, lineNumber: 1, columnNumber: 17 },
          children: [4],
        },
        { id: 4, callFrame: { functionName: "burn", url, lineNumber: 0, columnNumber: 13 } },
        {
          id: 5,
          callFrame: { functionName: "", url, lineNumber: 1, columnNumber: column },
          children: [6],
        },
        { id: 6, callFrame: { functionName: "burn", url, lineNumber: 0, columnNumber: 13 } },
      ],
      samples: [4, 6, 6],
      timeDeltas: [4000, 7000, 7000],
    };

    const { hotFunctions, hotPath } = parseProfile(JSON.stringify(raw), checkout);

    expect(hotFunctions.find((f) => f.name === "schedule")).toEqual({
      name: "schedule",
      file: "sample.ts",
      line: 2,
      selfMs: 0,
      totalMs: 4,
    });
    expect(hotFunctions.find((f) => f.name === "(anonymous in schedule)")).toEqual({
      name: "(anonymous in schedule)",
      file: "sample.ts",
      line: 2,
      selfMs: 0,
      totalMs: 14,
    });
    expect(hotPath.map((i) => hotFunctions[i]!.name)).toEqual(["(anonymous in schedule)", "burn"]);
  });

test.each([
  { deltas: [4000, 3000, 2000, 1000], expected: "(anonymous)" },
  { deltas: [5000, 2000, 2000, 1000], expected: "(anonymous in alpha)" },
])(
  "native anonymous frames only take a caller with at least half the inclusive weight: $expected",
  ({ deltas, expected }) => {
    const native = (id: number, functionName: string, children?: number[]) => ({
      id,
      callFrame: { functionName, url: "", lineNumber: -1 },
      children,
    });

    const parsed = parseProfile(
      JSON.stringify({
        startTime: 0,
        endTime: 10_000,
        nodes: [
          native(1, "(root)", [2, 4, 6, 8]),
          native(2, "alpha", [3]),
          native(3, ""),
          native(4, "beta", [5]),
          native(5, ""),
          native(6, "gamma", [7]),
          native(7, ""),
          native(8, ""),
        ],
        samples: [3, 5, 7, 8],
        timeDeltas: deltas,
      }),
      "/checkout"
    );

    expect(parsed.hotFunctions[0]).toEqual({
      name: expected,
      file: null,
      line: null,
      selfMs: 10,
      totalMs: 10,
    });
  }
);

test("real Bun CPU profile merges the resumed body but not the timer on the same line, and keeps node: lines", async () => {
  const dir = newTempDir("profile-bun-real-", { short: true });

  try {
    const raw = rawBunProfile(
      dir,
      [
        'import { spawnSync } from "node:child_process";',
        "const burn = (ms: number) => {",
        "  const end = performance.now() + ms;",
        "  let acc = 0;",
        "  while (performance.now() < end) acc = (acc + 1) | 0;",
        "  return acc;",
        "};",
        "const command = () =>",
        "  new Promise<number>((resolve) => {",
        "    resolve(burn(25));",
        "  });",
        "const bind = async () => { setTimeout(() => { burn(50); }, 1);",
        "  let sum = burn(25);",
        "  await Promise.resolve();",
        "  sum += burn(25);",
        "  await new Promise<void>((done) => {",
        "    sum += burn(25);",
        "    setTimeout(() => { sum += burn(25); done(); }, 2);",
        "  });",
        "  sum += await command();",
        '  spawnSync(process.execPath, ["-e", "1"]);',
        "  return sum;",
        "};",
        "await bind();",
        "",
      ].join("\n")
    );

    const RawProfile = Schema.Struct({
      nodes: Schema.Array(
        Schema.Struct({
          callFrame: Schema.Struct({
            functionName: Schema.String,
            lineNumber: Schema.Int,
          }),
        })
      ),
    });

    const rawNodes = Schema.decodeUnknownSync(Schema.fromJsonString(RawProfile))(raw).nodes;

    expect(
      rawNodes.some((n) => n.callFrame.functionName === "" && n.callFrame.lineNumber === 11)
    ).toBe(true);
    expect(rawNodes.some((n) => n.callFrame.functionName === "(root)")).toBe(true);

    const parsed = parseProfile(raw, dir);

    expect(parsed.hotFunctions.find((f) => f.name === "(root)")).toBeUndefined();
    const bindFrames = parsed.hotFunctions.filter((f) => f.file === "sample.ts" && f.line === 12);
    // The two frames sort by sampled time, which varies between runs.
    expect(bindFrames.map((f) => f.name).toSorted()).toEqual(["(anonymous in bind)", "bind"]);

    const resumed = parsed.nodes.find(
      (n) => n.parent === null && parsed.hotFunctions[n.functionIndex]?.name === "bind"
    );

    expect(resumed?.durationMs).toBeGreaterThan(0);
    expect(parsed.hotFunctions.some((f) => f.name === "(anonymous in bind)")).toBe(true);
    expect(parsed.hotFunctions.some((f) => f.name === "(anonymous in command)")).toBe(true);

    const nodeSpawn = parsed.hotFunctions.find(
      (f) => f.name === "spawnSync" && f.file === "node:child_process"
    );

    expect(nodeSpawn?.line).toBeGreaterThan(0);
  } finally {
    await removeTempDirSettled(dir);
  }
});
