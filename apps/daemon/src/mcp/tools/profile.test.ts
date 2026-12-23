import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { Profile, ProfileId, SpanId, Timestamp, TraceId, TraceSummary } from "@polaris/protocol";
import { LATE_ATTACH_LIMIT, Profiles } from "../../traces/profiles/index.ts";
import { withProfiles } from "../../traces/profiles/testing.ts";
import { TEST_SESSION, TRACE_ID, traceFixture, spanFixture } from "../../traces/testing.ts";
import { TraceSessions, TraceStore } from "../../traces/index.ts";
import { sessionProfileTools } from "../sessions/profiles.ts";
import { unavailableSessions } from "../sessions/index.ts";
import { profileTool, profileView, ProfileRefusal } from "./profile.ts";
import { attachSessionTools, constellationTools } from "./index.ts";
import { everyServiceSessions, fakeCommands } from "../testing.ts";
import { bindings } from "./data.testing.ts";

const text = (result: Awaited<ReturnType<ReturnType<typeof profileTool>["call"]>>) =>
  result.content[0]!.text;

test("profile is available on every binding with strict selectors and execution annotation", async () => {
  for (const binding of bindings) {
    const commands = fakeCommands().commands;
    attachSessionTools(commands, everyServiceSessions());
    const tool = constellationTools(binding, commands).find((t) => t.name === "profile")!;

    expect(tool.annotations?.readOnlyHint).toBe(false);

    for (const input of [
      {},
      { command: ["bun"], process: 123 },
      { id: "x", waitSeconds: 1 },
      { command: [] },
      { process: 0 },
      { attach: 0 },
      { attach: 1, process: 1 },
      { attach: 1, seconds: 31 },
      { attach: 1, waitSeconds: 1 },
      { command: ["node"], seconds: 1 },
      { self: false },
      { self: true, seconds: 0 },
      { self: true, seconds: 31 },
      { self: true, waitSeconds: 1 },
      { self: true, command: ["bun"] },
      { self: true, attach: 1 },
      { self: true, process: 1 },
      { self: true, id: "x" },
      { seconds: 5 },
      { command: ["bun"], sessionId: "forged" },
    ])
      expect((await tool.call(input)).structuredContent?.code).toBe("E-INPUT");

    expect((await tool.call({ self: true, waitSeconds: 1 })).structuredContent?.fix).toContain(
      "seconds only to attach or self"
    );
  }

  const unattached = profileTool(TEST_SESSION, unavailableSessions);

  expect((await unattached.call({ command: ["bun", "test"] })).structuredContent?.code).toBe(
    "E-PROFILE-UNAVAILABLE"
  );
});

test("profile with a requestId records once across retries, and names the pid and the next call (ENG-1238)", async () => {
  let runs = 0;

  const recording = Profile.make({
    id: ProfileId.make("p-1"),
    command: "bun server.ts",
    runtime: "bun",
    pid: 4242,
    turn: null,
    startedAt: Timestamp.make(new Date().toISOString()),
    durationMs: 0,
    path: null,
    status: "recording",
  });

  const capture = () =>
    Effect.sync(() => {
      runs += 1;

      return recording;
    });

  const tool = profileTool(TEST_SESSION, {
    ...unavailableSessions,
    profiles: {
      capture,
      restart: capture,
      get: () => Effect.die("a recording is not read"),
      overlapping: () => Effect.succeed({ traces: [], total: 0 }),
    },
  });

  const input = { command: ["bun", "server.ts"], requestId: "profile-1" };
  const first = await tool.call(input);

  expect(text(await tool.call(input))).toBe(text(first));
  expect(runs).toBe(1);
  expect(text(first)).toContain("profile p-1 · pid 4242");
  expect(text(first)).toContain('Call profile {"id": "p-1"} after the command exits.');

  // Without a key each call records anew: a later run of the same command is a new recording.
  await tool.call({ command: ["bun", "server.ts"] });
  await tool.call({ command: ["bun", "server.ts"] });
  expect(runs).toBe(3);
});

test(
  "MCP reads a captured profile and includes only checkout-scoped overlapping spans",
  () =>
    withProfiles(async ({ runtime }) => {
      const services = await runtime.runPromise(
        Effect.gen(function* () {
          const profiles = yield* Profiles;
          const sessions = yield* TraceSessions;
          const store = yield* TraceStore;

          return { profiles, sessions, store };
        })
      );

      // Anchor the fixed offsets inside the real Trace Store's retention window.
      const startedAt = Timestamp.make(new Date().toISOString());

      const profile = Profile.make({
        id: ProfileId.make("overlap"),
        command: "bun server.ts",
        runtime: "bun",
        pid: 4242,
        turn: null,
        startedAt,
        durationMs: 250,
        path: "/profiles/overlap.cpuprofile",
        status: "completed",
      });

      const detail = {
        profile,
        hotFunctions: [{ name: "serve", file: "server.ts", line: 5, selfMs: 12, totalMs: 15 }],
        hotPath: [0],
        nodes: [],
      };

      const profiles: Profiles["Service"] = {
        ...services.profiles,
        capture: () => Effect.succeed(profile),
        get: (_session, id) =>
          id === profile.id ? Effect.succeed(detail) : Effect.die("Wrong profile ID"),
      };

      const tool = profileTool(TEST_SESSION, {
        ...unavailableSessions,
        profiles: sessionProfileTools(profiles, services.sessions, services.store),
      });

      const context = await runtime.runPromise(services.sessions.session(TEST_SESSION));
      const start = BigInt(Date.parse(detail.profile.startedAt)) * 1_000_000n;
      const span = spanFixture({ start: start.toString() });

      const ingest = (checkout: string, traceId: string, time: bigint) =>
        runtime.runPromise(
          services.store.ingest({
            bytes: new TextEncoder().encode(
              JSON.stringify(
                traceFixture([
                  {
                    ...span,
                    traceId,
                    startTimeUnixNano: time.toString(),
                    endTimeUnixNano: (time + 1_000_000n).toString(),
                  },
                ])
              )
            ),
            signal: "traces",
            contentType: "application/json",
            context: { ...context, checkout },
          })
        );

      await ingest(context.checkout, TRACE_ID, start);
      await ingest("/elsewhere", "b".repeat(32), start);
      await ingest(context.checkout, "c".repeat(32), start - 1000_000_000n);

      const later =
        start + BigInt(Math.ceil(detail.profile.durationMs * 1_000_000)) + 1_000_000_000n;

      await runtime.runPromise(
        services.store.ingest({
          bytes: new TextEncoder().encode(
            JSON.stringify(
              traceFixture(
                Array.from({ length: 201 }, (_, i) => ({
                  ...span,
                  traceId: (i + 1).toString(16).padStart(32, "0"),
                  startTimeUnixNano: later.toString(),
                  endTimeUnixNano: (later + 1_000_000n).toString(),
                }))
              )
            )
          ),
          signal: "traces",
          contentType: "application/json",
          context,
        })
      );

      for (const input of [{ command: ["bun", "server.ts"] }, { id: profile.id }]) {
        const read = await tool.call(input);
        expect(read.isError).not.toBe(true);
        expect(read.structuredContent?.traces).toEqual([expect.objectContaining({ id: TRACE_ID })]);
        expect(read.structuredContent?.traceCount).toBe(1);
        expect(text(read)).toContain(TRACE_ID.slice(0, 8));
        expect(text(read)).toContain("serve  server.ts:5");
        expect(text(read)).toContain(profile.path!);
      }

      expect((await tool.call({ process: process.pid })).structuredContent).toMatchObject({
        code: "E-PROFILE-PROCESS-NOT-OWNED",
        message: "Polaris didn't start this process",
      });
    }),
  20_000
);

test("profile text ranks project locations first in each view, preserves function indices and stays below 16000 characters", () => {
  const profile = Profile.make({
    id: ProfileId.make("test"),
    command: "bun test",
    runtime: "bun",
    pid: 123,
    turn: null,
    startedAt: Timestamp.make(new Date().toISOString()),
    durationMs: 10,
    path: "/profiles/test.cpuprofile",
    status: "completed",
  });

  const hotFunctions = Array.from({ length: 100 }, (_, i) => ({
    name: `function ${i} ${"x".repeat(400)}`,
    file: i === 50 ? "src/work.ts" : "node:internal",
    line: 10,
    selfMs: 100 - i,
    totalMs: 100 - i,
  }));

  const detail = { profile, hotFunctions, hotPath: [0, 50], nodes: [] };
  const before = JSON.stringify(detail);
  const output = profileView(detail, { traces: [], total: 0 });

  // The pid process takes is in the header (ENG-1238).
  expect(output.split("\n")[0]).toEndWith("profile test · pid 123");
  expect(output.length).toBeLessThanOrEqual(16000);
  const lines = output.split("\n");

  for (const heading of ["Hot functions · self time", "Hot functions · total time"]) {
    const ranking = lines.indexOf(heading);
    expect(ranking).toBeGreaterThan(0);
    expect(lines[ranking + 1]).toMatch(/function 50 .*src\/work\.ts:10$/);
    expect(lines[ranking + 2]).toMatch(/function 0 .*node:internal:10$/);
  }

  const path = lines.indexOf("Hot path");
  expect(path).toBeGreaterThan(0);
  expect(lines[path + 1]).toMatch(/^function 0 .*node:internal:10$/);
  expect(lines[path + 2]).toMatch(/^  function 50 .*src\/work\.ts:10$/);
  expect(output).toContain("lines omitted");
  expect(output).toContain("Hot path");
  expect(output).toContain("Hot functions · total time");
  expect(output).toContain("Overlapping traces");
  expect(JSON.stringify(detail)).toBe(before);
});

test("P4-5: MCP profile summaries bound UTF-8 JSON, retain top frames", async () => {
  const profile = Profile.make({
    id: ProfileId.make("large"),
    command: "node server",
    runtime: "node",
    pid: 123,
    turn: null,
    startedAt: Timestamp.make(new Date().toISOString()),
    durationMs: 100,
    path: "/profiles/large.cpuprofile",
    status: "completed",
  });

  const hotFunctions = Array.from({ length: 200_000 }, (_, i) => ({
    name: `frame ${i} ${'😀\\"'.repeat(100)}`,
    file: "src/work.ts",
    line: i + 1,
    selfMs: 200_000 - i,
    totalMs: 200_000 - i,
  }));

  const detail = {
    profile,
    hotFunctions,
    hotPath: Array.from({ length: 256 }, (_, i) => i),
    nodes: Array.from({ length: 500_000 }, () => ({
      parent: null,
      functionIndex: 0,
      startMs: 0,
      durationMs: 1,
    })),
  };

  const tool = profileTool(TEST_SESSION, {
    ...unavailableSessions,
    profiles: {
      capture: () => Effect.succeed(profile),
      restart: () => Effect.succeed(profile),
      get: () => Effect.succeed({ detail, self: false }),
      overlapping: () => Effect.succeed({ traces: [], total: 0 }),
    },
  });

  for (const selector of [{ id: profile.id }, { command: ["node", "server"] }]) {
    const result = await tool.call(selector);
    expect(Buffer.byteLength(JSON.stringify(result.structuredContent))).toBeLessThanOrEqual(16_000);
    expect(result.structuredContent).toMatchObject({
      functionCount: 200_000,
      nodeCount: 500_000,
    });

    const frames = Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ index: Schema.Number, selfMs: Schema.Number }))
    )(result.structuredContent?.hotFunctions);

    expect(frames[0]).toEqual({ index: 0, selfMs: 200_000 });
    expect(result.structuredContent).not.toHaveProperty("nodes");
    expect(text(result)).toContain("Traces (⌘5)");
  }
});

test.each([
  ["attach", "node", true],
  ["attach", "bun", false],
  ["restart", "node", false],
  ["command", "node", false],
] as const)(
  "an MCP profile made by %s on %s names the late-attach limit: %p",
  (origin, runtime, noted) => {
    const profile = Profile.make({
      id: ProfileId.make("p1"),
      command: runtime === "bun" ? "polaris daemon" : "node server.js",
      runtime,
      pid: 42,
      turn: null,
      startedAt: Timestamp.make(new Date().toISOString()),
      durationMs: 5000,
      path: "/profiles/p1.cpuprofile",
      status: "completed",
      origin,
    });

    const output = profileView(
      { profile, hotFunctions: [], hotPath: [], nodes: [] },
      { traces: [], total: 0 }
    );

    expect(output.includes(LATE_ATTACH_LIMIT)).toBe(noted);
  }
);

test("profile self keeps requestId idempotency and still checks Developer Mode at call time (ENG-1394)", async () => {
  let runs = 0;
  let allowed = true;

  const completed = Profile.make({
    id: ProfileId.make("p-self"),
    command: "polaris daemon",
    runtime: "bun",
    pid: process.pid,
    turn: null,
    startedAt: Timestamp.make(new Date().toISOString()),
    durationMs: 1000,
    path: "/profiles/self.cpuprofile",
    status: "completed",
    origin: "attach",
    service: "polaris-daemon",
  });

  const detail = { profile: completed, hotFunctions: [], hotPath: [], nodes: [] };

  const gate = () =>
    allowed
      ? Effect.void
      : Effect.fail(
          new ProfileRefusal({
            code: "E-DEVELOPER-MODE",
            message: "Developer Mode is off.",
            fix: "Turn on Developer Mode in Settings.",
          })
        );

  const tool = profileTool(TEST_SESSION, {
    ...unavailableSessions,
    profiles: {
      capture: () => Effect.die("unused"),
      restart: () => Effect.die("unused"),
      selfGate: gate,
      self: () =>
        Effect.gen(function* () {
          yield* gate();
          runs += 1;

          return completed;
        }),
      get: () => Effect.succeed({ detail, self: true }),
      overlapping: () => Effect.succeed({ traces: [], total: 0 }),
    },
  });

  const input = { self: true, seconds: 1, requestId: "self-1" };
  const first = await tool.call(input);

  expect(first.isError).not.toBe(true);
  expect(text(await tool.call(input))).toBe(text(first));
  expect(runs).toBe(1);

  // Turning Developer Mode off refuses even a cached requestId retry.
  allowed = false;
  const refused = await tool.call(input);

  expect(refused.isError).toBe(true);
  expect(refused.structuredContent?.code).toBe("E-DEVELOPER-MODE");
});

test("a retry with the same requestId gets a recording that failed after its command ran, without running it again (ENG-1238)", async () => {
  let runs = 0;

  const failed = Profile.make({
    id: ProfileId.make("p-failed"),
    command: "bun migrate.ts",
    runtime: "bun",
    pid: 4343,
    turn: null,
    startedAt: Timestamp.make(new Date().toISOString()),
    durationMs: 120,
    path: null,
    status: "failed",
  });

  const capture = () =>
    Effect.sync(() => {
      runs += 1;

      return failed;
    });

  const tool = profileTool(TEST_SESSION, {
    ...unavailableSessions,
    profiles: {
      capture,
      restart: capture,
      get: () => Effect.die("a failed recording is not read"),
      overlapping: () => Effect.succeed({ traces: [], total: 0 }),
    },
  });

  const input = { command: ["bun", "migrate.ts"], requestId: "migrate-1" };

  await tool.call(input);
  expect(text(await tool.call(input))).toContain("No valid artifact was produced.");
  expect(runs).toBe(1);
});

test.each([
  ["id", "E-DEVELOPER-MODE", "Developer Mode is off.", "Turn on Developer Mode in Settings."],
  [
    "id",
    "E-SWEEP-INDEPENDENT",
    "Paired Sweeps are running on Polaris's own traces.",
    "Finish the paired Sweep before reading Daemon self-profiles.",
  ],
  ["self", "E-DEVELOPER-MODE", "Developer Mode is off.", "Turn on Developer Mode in Settings."],
  [
    "self",
    "E-SWEEP-INDEPENDENT",
    "Paired Sweeps are running on Polaris's own traces.",
    "Finish the paired Sweep before reading Daemon self-profiles.",
  ],
] as const)(
  "V-118: revoking %s selector with %s while overlapping loads refuses without leaking profile data",
  async (selector, code, message, fix) => {
    let allowed = true;
    let releaseOverlap!: () => void;
    let markOverlapStarted!: () => void;

    const overlapStarted = new Promise<void>((resolve) => {
      markOverlapStarted = resolve;
    });

    const overlapReleased = new Promise<void>((resolve) => {
      releaseOverlap = resolve;
    });

    const selfProfile = Profile.make({
      id: ProfileId.make("p-self-race"),
      command: "polaris daemon",
      runtime: "bun",
      pid: process.pid,
      turn: null,
      startedAt: Timestamp.make(new Date().toISOString()),
      durationMs: 1000,
      path: "/profiles/self-race.cpuprofile",
      status: "completed",
      origin: "attach",
      service: "polaris-daemon",
    });

    const detail = {
      profile: selfProfile,
      hotFunctions: [
        {
          name: "secretDaemonHotFrame",
          file: "apps/daemon/src/engine.ts",
          line: 42,
          selfMs: 50,
          totalMs: 50,
        },
      ],
      hotPath: [0],
      nodes: [],
    };

    const gate = () =>
      Effect.suspend(() =>
        allowed ? Effect.void : Effect.fail(new ProfileRefusal({ code, message, fix }))
      );

    const tool = profileTool(TEST_SESSION, {
      ...unavailableSessions,
      profiles: {
        capture: () => Effect.die("unused"),
        restart: () => Effect.die("unused"),
        selfGate: gate,
        self: () => Effect.andThen(gate(), Effect.succeed(selfProfile)),
        get: () => Effect.andThen(gate(), Effect.succeed({ detail, self: true })),
        overlapping: () =>
          Effect.promise(async () => {
            markOverlapStarted();
            await overlapReleased;

            return {
              traces: [
                TraceSummary.make({
                  id: TraceId.make(TRACE_ID),
                  root: "daemon.rpc",
                  rootSpanId: SpanId.make("1".repeat(16)),
                  service: "polaris-daemon",
                  startedAt: Timestamp.make(new Date().toISOString()),
                  startTimeUnixNano: "0",
                  durationMs: 12,
                  spans: 1,
                  services: ["polaris-daemon"],
                  errors: 0,
                  status: "ok",
                  turn: null,
                  sessionId: null,
                  linked: false,
                  partial: false,
                }),
              ],
              total: 1,
            };
          }),
      },
    });

    const pending = tool.call(
      selector === "id" ? { id: selfProfile.id } : { self: true, seconds: 1 }
    );

    await overlapStarted;
    allowed = false;
    releaseOverlap();
    const result = await pending;

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({ code, message, fix });
    expect(text(result)).toContain("Fix:");
    expect(text(result)).not.toContain("secretDaemonHotFrame");
    expect(text(result)).not.toContain(selfProfile.id);
    expect(text(result)).not.toContain(TRACE_ID.slice(0, 8));
  }
);

test("V-118: ordinary retained profiles stay readable when the self gate turns off mid-overlap, and missing selfGate fails closed", async () => {
  let allowed = true;
  let releaseOverlap!: () => void;
  let markOverlapStarted!: () => void;

  const overlapStarted = new Promise<void>((resolve) => {
    markOverlapStarted = resolve;
  });

  const overlapReleased = new Promise<void>((resolve) => {
    releaseOverlap = resolve;
  });

  const ordinary = Profile.make({
    id: ProfileId.make("p-ordinary"),
    command: "bun test",
    runtime: "bun",
    pid: 9001,
    turn: null,
    startedAt: Timestamp.make(new Date().toISOString()),
    durationMs: 250,
    path: "/profiles/ordinary.cpuprofile",
    status: "completed",
    origin: "command",
  });

  const ordinaryDetail = { profile: ordinary, hotFunctions: [], hotPath: [], nodes: [] };

  const tool = profileTool(TEST_SESSION, {
    ...unavailableSessions,
    profiles: {
      capture: () => Effect.die("unused"),
      restart: () => Effect.die("unused"),
      selfGate: () =>
        Effect.suspend(() =>
          allowed
            ? Effect.void
            : Effect.fail(
                new ProfileRefusal({
                  code: "E-DEVELOPER-MODE",
                  message: "Developer Mode is off.",
                  fix: "Turn on Developer Mode in Settings.",
                })
              )
        ),
      get: () => Effect.succeed({ detail: ordinaryDetail, self: false }),
      overlapping: () =>
        Effect.promise(async () => {
          markOverlapStarted();
          await overlapReleased;

          return { traces: [], total: 0 };
        }),
    },
  });

  const pending = tool.call({ id: ordinary.id });
  await overlapStarted;
  allowed = false;
  releaseOverlap();
  const result = await pending;

  expect(result.isError).not.toBe(true);
  expect(text(result)).toContain(ordinary.id);

  // Without selfGate wired, a self-marked recording fails closed.
  const ungated = profileTool(TEST_SESSION, {
    ...unavailableSessions,
    profiles: {
      capture: () => Effect.die("unused"),
      restart: () => Effect.die("unused"),
      get: () => Effect.succeed({ detail: ordinaryDetail, self: true }),
      overlapping: () => Effect.succeed({ traces: [], total: 0 }),
    },
  });

  const closed = await ungated.call({ id: ordinary.id });
  expect(closed.isError).toBe(true);
  expect(closed.structuredContent?.code).toBe("E-PROFILE-UNAVAILABLE");
});
