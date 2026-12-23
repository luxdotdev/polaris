import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Profiler } from "node:inspector";
import { Effect, Exit, Fiber, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Profile, ProfileError, ProfileId, SessionId, Timestamp } from "@polaris/protocol";
import { DeveloperModeState } from "../../developerMode/service.ts";
import { newTempDir, removeTempDirSettled } from "../../platform/tempDir.testing.ts";
import { developerMode, makeTestDeveloperMode } from "../self/testing.ts";
import type { Profiles } from "./service.ts";
import { selfProfiler, type InspectorSession } from "./self.ts";

const TEST_SESSION = SessionId.make("sess-self-unit");

const sampleProfile = (): Profiler.Profile => ({
  nodes: [
    {
      id: 1,
      callFrame: {
        functionName: "(root)",
        scriptId: "0",
        url: "",
        lineNumber: -1,
        columnNumber: -1,
      },
    },
  ],
  startTime: 1000,
  endTime: 2000,
  samples: [1],
  timeDeltas: [1000],
});

interface FakeSessionOptions {
  readonly hangOn?: "Profiler.enable" | "Profiler.start" | "Profiler.stop" | "Profiler.disable";
  readonly failOn?: "connect" | "Profiler.enable" | "Profiler.start" | "Profiler.stop";
  readonly onStartResolved?: () => void;
  readonly onStopResolved?: () => void;
  readonly profile?: Profiler.Profile;
}

const makeFakeSession = (options: FakeSessionOptions = {}) => {
  const calls: string[] = [];
  let disconnects = 0;

  function post(
    method: "Profiler.enable" | "Profiler.start" | "Profiler.disable",
    callback: (error: Error | null) => void
  ): void;
  function post(
    method: "Profiler.stop",
    callback: (error: Error | null, params: Profiler.StopReturnType) => void
  ): void;
  function post(
    method: "Profiler.enable" | "Profiler.start" | "Profiler.disable" | "Profiler.stop",
    callback:
      | ((error: Error | null) => void)
      | ((error: Error | null, params: Profiler.StopReturnType) => void)
  ): void {
    calls.push(method);

    if (options.hangOn === method) return;

    queueMicrotask(() => {
      if (options.failOn === method) {
        // SAFETY: Inspector callbacks always accept an Error as the first argument.
        (callback as (error: Error | null) => void)(new Error(`${method} failed`));

        return;
      }

      if (method === "Profiler.stop") {
        // SAFETY: The Profiler.stop overload guarantees callback accepts StopReturnType.
        callback(null, {
          profile: options.profile ?? sampleProfile(),
        });
        options.onStopResolved?.();

        return;
      }

      // SAFETY: Void profiler methods pass only `null` to their callback.
      (callback as (error: Error | null) => void)(null);

      if (method === "Profiler.start") options.onStartResolved?.();
    });
  }

  const session: InspectorSession = {
    connect() {
      calls.push("connect");

      if (options.failOn === "connect") throw new Error("connect failed");
    },
    disconnect() {
      disconnects += 1;
    },
    post,
  };

  return { session, calls, disconnects: () => disconnects };
};

const makeFakeRecord = (root: string) => {
  const active = new Set<string>();
  const retained = new Set<string>();
  const discarded: string[] = [];
  const finished: string[] = [];
  const directories = new Map<string, string>();
  let nextId = 0;

  const record: Profiles["Service"]["record"] = (_sessionId, meta) =>
    Effect.acquireRelease(
      Effect.promise(async () => {
        const id = ProfileId.make(`self-${++nextId}`);
        const directory = join(root, id);
        await mkdir(directory, { recursive: true });
        active.add(id);
        directories.set(id, directory);

        const base = Profile.make({
          id,
          command: meta.command,
          runtime: meta.runtime,
          pid: meta.pid,
          turn: null,
          startedAt: Timestamp.make(new Date().toISOString()),
          durationMs: 0,
          path: null,
          status: "recording",
          origin: "attach",
          ...(meta.service === undefined ? undefined : { service: meta.service }),
        });

        return {
          profile: base,
          directory,
          finish: Effect.sync(() => {
            active.delete(id);
            retained.add(id);
            finished.push(id);

            return Profile.make({
              ...base,
              status: "completed",
              durationMs: 10,
              path: join(directory, "self.cpuprofile"),
            });
          }),
        };
      }),
      (recording, exit) =>
        Exit.isSuccess(exit)
          ? Effect.void
          : Effect.promise(async () => {
              active.delete(recording.profile.id);
              discarded.push(recording.profile.id);
              await rm(recording.directory, { recursive: true, force: true });
            })
    );

  return { record, active, retained, discarded, finished, directories };
};

class GateRefusal extends Schema.TaggedError<GateRefusal>()("GateRefusal", {
  code: Schema.Literal("E-DEVELOPER-MODE"),
}) {}

test.each(["Profiler.enable", "Profiler.start", "Profiler.stop"] as const)(
  "V-119/V-121: hung %s times out, disconnects, discards recording and frees slots",
  async (method) => {
    const root = newTempDir("self-timeout-", { short: true });

    try {
      const fake = makeFakeRecord(root);
      const hung = makeFakeSession({ hangOn: method });
      const healthy = makeFakeSession();
      let index = 0;

      const self = selfProfiler(fake.record, {
        createSession: () => (index++ === 0 ? hung.session : healthy.session),
        inspectorTimeoutMs: 25,
        secondMs: 0,
        cooldownMs: 0,
      });

      const error = await Effect.runPromise(self(TEST_SESSION, 1).pipe(Effect.flip));

      expect(error).toBeInstanceOf(ProfileError);
      expect(error.code).toBe("E-PROFILE-UNAVAILABLE");
      expect(error.fix).toContain("The Daemon's profiler didn't answer");
      expect(error.fix).toContain("restart the Daemon");
      expect(hung.disconnects()).toBe(1);
      expect(fake.active.size).toBe(0);
      expect(fake.retained.size).toBe(0);
      expect(fake.discarded).toHaveLength(1);
      expect(await readdir(root)).toEqual([]);

      // Both single-flight and recording slots are free for the next recording.
      const recovered = await Effect.runPromise(self(TEST_SESSION, 1));
      expect(recovered.status).toBe("completed");
      expect(healthy.disconnects()).toBe(1);
    } finally {
      await removeTempDirSettled(root);
    }
  }
);

test.each(["Profiler.stop", "Profiler.disable"] as const)(
  "V-119/V-121: interrupting while cleanup %s hangs still disconnects and frees slots",
  async (method) => {
    const root = newTempDir("self-int-hang-", { short: true });

    try {
      const fake = makeFakeRecord(root);
      let resolveStart!: () => void;

      const startResolved = new Promise<void>((resolve) => {
        resolveStart = resolve;
      });

      const hung = makeFakeSession({ hangOn: method, onStartResolved: resolveStart });
      const healthy = makeFakeSession();
      let index = 0;

      const self = selfProfiler(fake.record, {
        createSession: () => (index++ === 0 ? hung.session : healthy.session),
        inspectorTimeoutMs: 25,
        secondMs: 1,
      });

      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(self(TEST_SESSION, 10));
          yield* Effect.promise(() => startResolved);
          yield* Fiber.interrupt(fiber);
        }).pipe(Effect.provide(TestClock.layer()))
      );

      expect(hung.calls).toContain("Profiler.stop");
      expect(hung.disconnects()).toBe(1);
      expect(fake.active.size).toBe(0);
      expect(fake.retained.size).toBe(0);
      expect(fake.discarded).toHaveLength(1);
      expect(await readdir(root)).toEqual([]);

      const recovered = await Effect.runPromise(self(TEST_SESSION, 1));
      expect(recovered.status).toBe("completed");
    } finally {
      await removeTempDirSettled(root);
    }
  }
);

test.each(["connect", "Profiler.enable"] as const)(
  "SR nit: %s failure Fix explains what to check rather than saying retry",
  async (failOn) => {
    const root = newTempDir("self-connect-fail-", { short: true });

    try {
      const fake = makeFakeRecord(root);
      const broken = makeFakeSession({ failOn });

      const self = selfProfiler(fake.record, {
        createSession: () => broken.session,
        inspectorTimeoutMs: 25,
        secondMs: 0,
      });

      const error = await Effect.runPromise(self(TEST_SESSION, 1).pipe(Effect.flip));

      expect(error.code).toBe("E-PROFILE-UNAVAILABLE");
      expect(error.fix.toLowerCase()).not.toContain("retry");
      expect(error.fix).toContain("node:inspector");
      expect(broken.disconnects()).toBe(1);
      expect(fake.active.size).toBe(0);
      expect(fake.discarded).toHaveLength(1);
    } finally {
      await removeTempDirSettled(root);
    }
  }
);

test("SR-1/V-120: beforeFinish refusal after Profiler.stop discards recording without writing or finishing", async () => {
  const root = newTempDir("self-before-finish-", { short: true });

  try {
    const fake = makeFakeRecord(root);
    let allow = true;

    const session = makeFakeSession({
      onStopResolved: () => {
        allow = false;
      },
    });

    const self = selfProfiler(fake.record, {
      createSession: () => session.session,
      inspectorTimeoutMs: 25,
      pollMs: 5_000,
      secondMs: 0,
    });

    const error = await Effect.runPromise(
      self(TEST_SESSION, 1, {
        beforeFinish: Effect.suspend(() =>
          allow ? Effect.void : Effect.fail(new GateRefusal({ code: "E-DEVELOPER-MODE" }))
        ),
      }).pipe(Effect.flip)
    );

    expect(error).toBeInstanceOf(GateRefusal);
    expect(error.code).toBe("E-DEVELOPER-MODE");
    expect(session.calls).toContain("Profiler.stop");
    expect(session.calls).toContain("Profiler.disable");
    expect(session.disconnects()).toBe(1);
    expect(fake.finished).toEqual([]);
    expect(fake.retained.size).toBe(0);
    expect(fake.discarded).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await removeTempDirSettled(root);
  }
});

test("SR-1/V-120: turning Developer Mode off mid-capture stops the Profiler early and discards", async () => {
  const root = newTempDir("self-early-stop-", { short: true });

  try {
    const fake = makeFakeRecord(root);
    let resolveStart!: () => void;

    const startResolved = new Promise<void>((resolve) => {
      resolveStart = resolve;
    });

    const session = makeFakeSession({ onStartResolved: resolveStart });
    const mode = await Effect.runPromise(makeTestDeveloperMode(developerMode({ stored: true })));

    const devState = await Effect.runPromise(
      Effect.provide(Effect.service(DeveloperModeState), mode.layer)
    );

    const self = selfProfiler(fake.record, {
      createSession: () => session.session,
      inspectorTimeoutMs: 50,
      developerMode: devState,
    });

    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          self(TEST_SESSION, 10, {
            beforeFinish: Effect.flatMap(devState.current, (current) =>
              current.effective
                ? Effect.void
                : Effect.fail(new GateRefusal({ code: "E-DEVELOPER-MODE" }))
            ),
          })
        );

        yield* Effect.promise(() => startResolved);
        yield* mode.set(developerMode({ stored: false }));

        return yield* Fiber.join(fiber).pipe(Effect.flip);
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(error).toBeInstanceOf(GateRefusal);
    expect(error.code).toBe("E-DEVELOPER-MODE");
    expect(session.calls).toContain("Profiler.stop");
    expect(session.disconnects()).toBe(1);
    expect(fake.finished).toEqual([]);
    expect(fake.discarded).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await removeTempDirSettled(root);
  }
});

test("SR-3: oversized payload and write failure discard the recording and leave nothing retained", async () => {
  const root = newTempDir("self-failure-paths-", { short: true });

  try {
    // 1. Oversized payload.
    const oversizedFake = makeFakeRecord(root);
    const oversizedSession = makeFakeSession();

    const oversizedSelf = selfProfiler(oversizedFake.record, {
      createSession: () => oversizedSession.session,
      inspectorTimeoutMs: 50,
      maxBytes: 16,
      secondMs: 0,
    });

    const oversizedError = await Effect.runPromise(
      oversizedSelf(TEST_SESSION, 1).pipe(Effect.flip)
    );

    expect(oversizedError.code).toBe("E-PROFILE-INVALID");
    expect(oversizedSession.disconnects()).toBe(1);
    expect(oversizedFake.finished).toEqual([]);
    expect(oversizedFake.discarded).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);

    // 2. Write failure (pre-existing self.cpuprofile collides with flag: "wx").
    const writeFake = makeFakeRecord(root);

    const writeSession = makeFakeSession({
      onStartResolved: () => {
        const dir = [...writeFake.directories.values()][0]!;
        writeFileSync(join(dir, "self.cpuprofile"), "conflict", { mode: 0o600 });
      },
    });

    const writeSelf = selfProfiler(writeFake.record, {
      createSession: () => writeSession.session,
      inspectorTimeoutMs: 50,
      secondMs: 0,
    });

    const writeError = await Effect.runPromise(writeSelf(TEST_SESSION, 1).pipe(Effect.flip));

    expect(writeError.code).toBe("E-PROFILE-UNAVAILABLE");
    expect(writeError.fix).toContain("permissions");
    expect(writeSession.disconnects()).toBe(1);
    expect(writeFake.finished).toEqual([]);
    expect(writeFake.discarded).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await removeTempDirSettled(root);
  }
});

test("V-119: hung Profiler.disable on normal completion still disconnects and returns the profile", async () => {
  const root = newTempDir("self-disable-hang-", { short: true });

  try {
    const fake = makeFakeRecord(root);
    const hungDisable = makeFakeSession({ hangOn: "Profiler.disable" });

    const self = selfProfiler(fake.record, {
      createSession: () => hungDisable.session,
      inspectorTimeoutMs: 40,
      secondMs: 0,
    });

    const profile = await Effect.runPromise(self(TEST_SESSION, 1));

    expect(profile.status).toBe("completed");
    expect(hungDisable.calls).toContain("Profiler.disable");
    expect(hungDisable.disconnects()).toBe(1);
    expect(fake.active.size).toBe(0);
  } finally {
    await removeTempDirSettled(root);
  }
});

test("ENG-1407/V-123: a self-profile over 10 seconds is refused before the profiler starts", async () => {
  const root = newTempDir("self-cap-", { short: true });

  try {
    const fake = makeFakeRecord(root);
    const session = makeFakeSession();
    const self = selfProfiler(fake.record, { createSession: () => session.session, secondMs: 0 });

    const error = await Effect.runPromise(self(TEST_SESSION, 11).pipe(Effect.flip));

    expect(error.code).toBe("E-PROFILE-INVALID");
    expect(error.message).toBe("A Daemon self-profile records for 1 to 10 seconds.");
    expect(session.calls).toEqual([]);
    expect((await Effect.runPromise(self(TEST_SESSION, 10))).status).toBe("completed");
  } finally {
    await removeTempDirSettled(root);
  }
});

test("ENG-1407/V-123: a self-profile is refused until a minute after the last one ended", async () => {
  const root = newTempDir("self-cooldown-", { short: true });

  try {
    const fake = makeFakeRecord(root);
    const sessions: Array<ReturnType<typeof makeFakeSession>> = [];
    let now = 1_000_000;

    const self = selfProfiler(fake.record, {
      createSession: () => {
        // The recording ends half a second after it began.
        now += 500;
        sessions.push(makeFakeSession());

        return sessions.at(-1)!.session;
      },
      now: () => now,
      secondMs: 0,
    });

    const record = () => Effect.runPromise(self(TEST_SESSION, 1));

    expect((await record()).status).toBe("completed");

    now += 100;
    const early = await Effect.runPromise(self(TEST_SESSION, 1).pipe(Effect.flip));
    expect(early.code).toBe("E-PROFILE-BUSY");
    expect(early.message).toBe("A Daemon self-profile ended less than a minute ago.");
    expect(early.fix).toBe("Wait 60 seconds, then retry.");

    now += 58_900;
    expect((await Effect.runPromise(self(TEST_SESSION, 1).pipe(Effect.flip))).fix).toBe(
      "Wait 1 second, then retry."
    );
    // A refused call records nothing and doesn't push the wait out.
    expect(sessions).toHaveLength(1);
    expect(fake.discarded).toEqual([]);

    now += 1_000;
    expect((await record()).status).toBe("completed");
    expect(sessions).toHaveLength(2);
  } finally {
    await removeTempDirSettled(root);
  }
});

test("ENG-1407: a wall clock that steps back doesn't lengthen the wait", async () => {
  const root = newTempDir("self-cooldown-clock-", { short: true });
  const wall = Date.now;
  let steppedBackMs = 0;

  try {
    Date.now = () => wall() - steppedBackMs;

    const self = selfProfiler(makeFakeRecord(root).record, {
      createSession: () => makeFakeSession().session,
      cooldownMs: 0,
      secondMs: 0,
    });

    expect((await Effect.runPromise(self(TEST_SESSION, 1))).status).toBe("completed");
    steppedBackMs = 3_600_000;
    expect((await Effect.runPromise(self(TEST_SESSION, 1))).status).toBe("completed");
  } finally {
    Date.now = wall;
    await removeTempDirSettled(root);
  }
});

test("ENG-1407/V-123: a recording that failed after the profiler ran also starts the wait", async () => {
  const root = newTempDir("self-cooldown-failed-", { short: true });

  try {
    const fake = makeFakeRecord(root);

    const self = selfProfiler(fake.record, {
      createSession: () => makeFakeSession({ failOn: "Profiler.stop" }).session,
      now: () => 0,
      secondMs: 0,
    });

    const failed = await Effect.runPromise(self(TEST_SESSION, 1).pipe(Effect.flip));
    expect(failed.code).toBe("E-PROFILE-UNAVAILABLE");
    expect((await Effect.runPromise(self(TEST_SESSION, 1).pipe(Effect.flip))).code).toBe(
      "E-PROFILE-BUSY"
    );
  } finally {
    await removeTempDirSettled(root);
  }
});

test("ENG-1407/V-123: a profile with too many nodes is refused before it is serialized", async () => {
  const root = newTempDir("self-nodes-", { short: true });

  try {
    const fake = makeFakeRecord(root);
    let serialized = false;

    const profile = {
      ...sampleProfile(),
      nodes: [...sampleProfile().nodes, ...sampleProfile().nodes],
      toJSON: () => {
        serialized = true;

        return {};
      },
    };

    const self = selfProfiler(fake.record, {
      createSession: () => makeFakeSession({ profile }).session,
      maxNodes: 1,
      secondMs: 0,
    });

    const error = await Effect.runPromise(self(TEST_SESSION, 1).pipe(Effect.flip));

    expect(error.code).toBe("E-PROFILE-INVALID");
    expect(error.fix).toBe("Record for fewer seconds and retry.");
    expect(serialized).toBe(false);
    expect(fake.discarded).toHaveLength(1);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await removeTempDirSettled(root);
  }
});
