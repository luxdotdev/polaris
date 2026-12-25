import { expect, spyOn, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createConnection } from "node:net";
import { Effect, Schema } from "effect";
import {
  ApprovalDecision,
  ApprovalRequest,
  Profile,
  ProfileError,
  DomainEvent,
  TraceAvailability,
} from "@polaris/protocol";
import { withProfiles } from "../profiles/testing.ts";
import { TraceRuntime } from "../runtime.ts";
import { Profiles } from "../profiles/index.ts";
import { TEST_SESSION } from "../testing.ts";
import { commit, turn } from "../authority.testing.ts";
import { patchTurn } from "../../store/model.ts";
import { EventStore } from "../../store/EventStore.ts";
import { decideSession } from "../../engine/session.ts";
import { TraceSessions, TraceStore } from "../index.ts";
import { sessionProfileTools } from "../../mcp/sessions/profiles.ts";
import { unavailableSessions } from "../../mcp/sessions/index.ts";
import { profileTool } from "../../mcp/tools/profile.ts";
import { waitFor } from "../../engine/testing.ts";
import type { ReadModel } from "../../store/model.ts";
import type { CaptureHandle, TargetRegistry } from "./registry.ts";
import { stillWaiting } from "../../../../../tooling/test/stillWaiting.ts";

const native = test.skipIf(process.platform !== "darwin" && process.platform !== "linux");

const hangGuardMs = 10_000;

const nativeTimeout = 30_000;

type ProfileFixture = Parameters<Parameters<typeof withProfiles>[0]>[0];

const eventually = async <A>(
  what: string,
  read: () => A | Promise<A>,
  accept: (value: A) => boolean
) => {
  const arrived = stillWaiting(() => what);

  while (true) {
    const value = await read();

    if (accept(value)) {
      arrived();

      return value;
    }

    await Bun.sleep(20);
  }
};

const decodeState = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ url: Schema.NullOr(Schema.String), exitedWorkers: Schema.Int })
  )
);

// The only workers in this child come from cooperative profiling; a URL only reports the TCP listener.
const program = `const fs = require('node:fs');
const inspector = require('node:inspector');
const state = process.argv[2];
let exitedWorkers = 0;
function publish() {
  fs.writeFileSync(state + '.tmp', JSON.stringify({ url: inspector.url() ?? null, exitedWorkers }));
  fs.renameSync(state + '.tmp', state);
}
process.on('fixture-worker-exit', () => { exitedWorkers++; publish(); });
function sampleWork() {
  let sum = 0;
  for (let i = 1; i <= 2_000_000; i++) sum += Math.sqrt(i);
  return sum;
}
setInterval(sampleWork, 20);
publish();`;

// Node's process-level worker notification can arrive after a promptly refused worker exits.
const workerObserver = `const threads = require('node:worker_threads');
if (threads.isMainThread) {
  const Worker = threads.Worker;
  threads.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      this.once('exit', () => process.emit('fixture-worker-exit'));
    }
  };
  require('node:module').syncBuiltinESMExports();
}`;

const awaitTarget = (targets: TargetRegistry, child: Pick<Bun.Subprocess, "pid" | "exitCode">) =>
  eventually(
    `cooperative Node target ${child.pid} to register`,
    () => {
      if (child.exitCode !== null) throw new Error(`Node target exited: ${child.exitCode}`);

      try {
        return targets.get(TEST_SESSION, child.pid);
      } catch (error) {
        if (error instanceof ProfileError && error.message.includes("not registered")) return null;
        throw error;
      }
    },
    (target) => target !== null
  ).then((target) => target!);

const launchTarget = async (
  root: string,
  targets: TargetRegistry,
  flags: string[] = [],
  args: string[] = []
) => {
  const state = join(root, "state.json");
  const script = join(root, "target.cjs");
  const preload = join(root, "worker-observer.cjs");
  await Promise.all([writeFile(script, program), writeFile(preload, workerObserver)]);
  const env = { ...process.env, ...(await targets.environment(TEST_SESSION)) };

  const argv = [Bun.which("node")!, "--require", preload, ...flags, script, state, ...args];

  const child = Bun.spawn(argv, {
    env,
    stdout: "ignore",
    stderr: "ignore",
  });

  const readState = async () => decodeState(await readFile(state, "utf8"));

  return {
    child,
    env,
    registered: () => awaitTarget(targets, child),
    ready: async () => {
      await eventually(
        `Node target ${child.pid} to publish its initial state`,
        () => Bun.file(state).exists(),
        Boolean
      );

      return readState();
    },
    workerExited: () =>
      eventually(
        `the inspector worker of Node target ${child.pid} to exit`,
        readState,
        (s) => s.exitedWorkers > 0
      ),
    stop: async () => {
      child.kill();
      await child.exited;
    },
  };
};

const pendingAttach = (runtime: ProfileFixture["runtime"], pid: number, signal: AbortSignal) => {
  const requestFor = (model: ReadModel) =>
    [...(model.sessions.get(TEST_SESSION)?.pending.values() ?? [])].find(
      (request) => request.profileAttach?.pid === pid
    );

  return runtime.runPromise(
    waitFor(
      (model) => requestFor(model) !== undefined,
      hangGuardMs,
      `attach Approval for pid ${pid}`
    ).pipe(Effect.map((model) => requestFor(model)!)),
    { signal }
  );
};

const respondToAttach = (
  runtime: ProfileFixture["runtime"],
  request: ApprovalRequest,
  decision: ApprovalDecision
) =>
  runtime.runPromise(
    Effect.flatMap(EventStore, (store) =>
      store.commit({
        commandId: null,
        decide: (model) =>
          Effect.succeed(
            decideSession(model.sessions.get(TEST_SESSION), {
              type: "approval.respond",
              requestId: request.id,
              decision,
              resolvedBy: "test user",
            }).events
          ),
      })
    )
  );

const observeCapture = (targets: TargetRegistry) => {
  const open = targets.open.bind(targets);
  const opened = Promise.withResolvers<CaptureHandle>();
  void opened.promise.catch(() => {});

  const calls = spyOn(targets, "open").mockImplementation((target, seconds) => {
    const result = open(target, seconds);
    opened.resolve(result);

    return result;
  });

  return { calls, opened: opened.promise };
};

native(
  "MCP cooperative Node approval captures into P4, closes the inspector and leaves the process running",
  () =>
    withProfiles(async ({ root, runtime, targets }) => {
      await runtime.runPromise(commit([DomainEvent.cases.TurnStarted.make({ turn: turn(0) })]));
      const node = await launchTarget(root, targets, [], ["TOKEN=correct\nhorse staple"]);
      const abort = new AbortController();
      const open = spyOn(targets, "open");

      try {
        const before = await node.ready();
        await node.registered();

        const tools = await runtime.runPromise(
          Effect.gen(function* () {
            return sessionProfileTools(yield* Profiles, yield* TraceSessions, yield* TraceStore);
          })
        );

        const running = profileTool(TEST_SESSION, { ...unavailableSessions, profiles: tools }).call(
          { attach: node.child.pid, seconds: 1 },
          abort.signal
        );

        try {
          const request = await pendingAttach(runtime, node.child.pid, abort.signal);
          expect(request.detail).toContain("without opening a network port");
          expect(request.profileAttach).toMatchObject({ pid: node.child.pid, seconds: 1 });
          expect(request.textExact).toBe(false);
          expect(before.url).toBeNull();
          expect(open).not.toHaveBeenCalled();
          await respondToAttach(
            runtime,
            request,
            ApprovalDecision.cases.Allow.make({ remember: false })
          );
          const result = await running;

          if (result.isError)
            throw new Error(`MCP profile refused: ${JSON.stringify(result.structuredContent)}`);
          const profile = Schema.decodeUnknownSync(Profile)(result.structuredContent?.profile);
          expect(profile).toMatchObject({
            origin: "attach",
            status: "completed",
            pid: node.child.pid,
          });
          expect(profile.command).toEndWith(" 'TOKEN=[redacted]'");

          const detail = await runtime.runPromise(
            Effect.flatMap(Profiles, (p) => p.get(TEST_SESSION, profile.id))
          );

          expect(detail.hotFunctions.length).toBeGreaterThan(0);
          expect((await node.workerExited()).url).toBeNull();
          expect(node.child.exitCode).toBeNull();
        } finally {
          abort.abort();
          await running.catch(() => {});
        }
      } finally {
        open.mockRestore();
        await node.stop();
      }
    }),
  nativeTimeout
);

native(
  "deny never opens Node's inspector; unknown and Bun pids are refused",
  () =>
    withProfiles(async ({ root, runtime, targets }) => {
      await runtime.runPromise(commit([DomainEvent.cases.TurnStarted.make({ turn: turn(0) })]));
      const node = await launchTarget(root, targets);

      const bun = Bun.spawn([process.execPath, "-e", "setInterval(()=>{},1000)"], {
        env: node.env,
        stdout: "ignore",
        stderr: "ignore",
      });

      const abort = new AbortController();
      const open = spyOn(targets, "open");

      try {
        await node.ready();
        await node.registered();

        const running = runtime.runPromiseExit(
          Effect.flatMap(Profiles, (p) => p.attach(TEST_SESSION, node.child.pid, 1)),
          { signal: abort.signal }
        );

        try {
          const request = await pendingAttach(runtime, node.child.pid, abort.signal);
          await respondToAttach(
            runtime,
            request,
            ApprovalDecision.cases.Deny.make({ reason: null })
          );
          expect((await running)._tag).toBe("Failure");
          expect((await node.ready()).url).toBeNull();
        } finally {
          abort.abort();
          await running;
        }

        for (const pid of [bun.pid, 2147483647]) {
          const result = await runtime.runPromiseExit(
            Effect.flatMap(Profiles, (p) => p.attach(TEST_SESSION, pid, 1))
          );

          expect(result._tag).toBe("Failure");
        }

        expect(open).not.toHaveBeenCalled();
        expect(bun.exitCode).toBeNull();
        expect(
          await runtime.runPromise(Effect.flatMap(Profiles, (p) => p.list(TEST_SESSION)))
        ).toEqual([]);
      } finally {
        open.mockRestore();
        bun.kill();
        await Promise.all([node.stop(), bun.exited]);
      }
    }),
  nativeTimeout
);

native(
  "P9-9: a sibling with the same launch capability cannot forge the registering peer PID",
  () =>
    withProfiles(async ({ root, targets }) => {
      const state = join(root, "unrelated.json");
      const script = join(root, "unrelated.cjs");
      await writeFile(script, program);

      const registration = await targets.environment(TEST_SESSION);

      const child = Bun.spawn([Bun.which("node")!, script, state], {
        env: {
          ...process.env,
          NODE_OPTIONS: "",
          POLARIS_PROFILE_SOCKET: "",
          POLARIS_PROFILE_TOKEN: registration.POLARIS_PROFILE_TOKEN!,
        },
        stdout: "ignore",
        stderr: "ignore",
      });

      try {
        await eventually(
          "the Node child to publish its initial state",
          () => Bun.file(state).exists(),
          (v) => v
        );

        const socket = createConnection({ path: registration.POLARIS_PROFILE_SOCKET! });

        try {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(
              () => reject(new Error("forged registration remained connected")),
              2000
            );

            socket.once("error", () => {});
            socket.once("close", () => {
              clearTimeout(timeout);
              resolve();
            });
            socket.once("connect", () =>
              socket.write(
                JSON.stringify({
                  kind: "register",
                  token: registration.POLARIS_PROFILE_TOKEN,
                  pid: child.pid,
                  runtime: "node",
                }) + "\n"
              )
            );
          });
        } finally {
          socket.destroy();
        }

        expect(() => targets.get(TEST_SESSION, child.pid)).toThrow("not registered");
        expect(decodeState(await readFile(state, "utf8")).url).toBeNull();
        expect(child.exitCode).toBeNull();
      } finally {
        child.kill();
        await child.exited;
      }
    }),
  60_000
);

test("ProfileAttach metadata is additive and old approval records still decode", () => {
  const prior = {
    id: "request",
    sessionId: "session",
    turnId: "turn",
    kind: "tool",
    title: "tool",
    detail: null,
    options: [],
    openedAt: "2026-10-31T00:00:00.000Z",
  };

  expect(Schema.decodeUnknownSync(ApprovalRequest)(prior).profileAttach).toBeUndefined();

  const attached = Schema.decodeUnknownSync(ApprovalRequest)({
    ...prior,
    profileAttach: { pid: 42, command: "node server.js", runtime: "node", seconds: 5 },
  });

  expect(attached.profileAttach?.runtime).toBe("node");

  const { profileAttach: _, ...olderFields } = ApprovalRequest.fields;

  const decodedByOlderClient = Schema.decodeUnknownSync(Schema.Struct(olderFields))(
    Schema.encodeSync(ApprovalRequest)(attached)
  );

  expect(decodedByOlderClient.title).toBe("tool");
  expect(decodedByOlderClient.kind).toBe("tool");
  expect("profileAttach" in decodedByOlderClient).toBe(false);
});

native(
  "an existing inspector is refused without closing it",
  () =>
    withProfiles(async ({ root, targets }) => {
      const node = await launchTarget(root, targets, ["--inspect=127.0.0.1:0"]);

      try {
        const { url } = await node.ready();

        if (url === null) throw new Error("Node did not start its own inspector");
        const target = await node.registered();
        const inspector = new URL("/json/list", url.replace(/^ws:/, "http:"));

        await Promise.resolve(
          expect(targets.open(target, 1)).rejects.toMatchObject({
            code: "E-PROFILE-ATTACH-REFUSED",
          })
        );
        expect((await node.workerExited()).url).toBe(url);
        const response = await fetch(inspector, { signal: AbortSignal.timeout(hangGuardMs) });
        expect(response.status).toBe(200);
        await response.arrayBuffer();
        expect(node.child.exitCode).toBeNull();
      } finally {
        await node.stop();
      }
    }),
  nativeTimeout
);

native.each(["original argv", "changed title"])(
  "disable-sigusr1 is respected without signalling the process: %s",
  (mode) =>
    withProfiles(async ({ root, targets }) => {
      const preload = join(root, "title.cjs");
      await writeFile(preload, mode === "changed title" ? "process.title='node opaque';" : "");
      const node = await launchTarget(root, targets, ["--disable-sigusr1", "--require", preload]);

      try {
        const state = await node.ready();
        expect(() => targets.get(TEST_SESSION, node.child.pid)).toThrow("not registered");
        expect(state.url).toBeNull();
        expect(node.child.exitCode).toBeNull();
      } finally {
        await node.stop();
      }
    }),
  nativeTimeout
);

native.each(["pending", "recording", "turn ended"])(
  "cancelling %s revokes attach authority and leaves no inspector or Profile",
  (phase) =>
    withProfiles(async ({ root, runtime, targets }) => {
      await runtime.runPromise(commit([DomainEvent.cases.TurnStarted.make({ turn: turn(0) })]));
      const node = await launchTarget(root, targets);
      const abort = new AbortController();
      const capture = observeCapture(targets);

      try {
        await node.ready();
        await node.registered();

        const running = runtime.runPromiseExit(
          Effect.flatMap(Profiles, (p) => p.attach(TEST_SESSION, node.child.pid, 30)),
          { signal: abort.signal }
        );

        try {
          const request = await pendingAttach(runtime, node.child.pid, abort.signal);

          if (phase !== "pending") {
            await respondToAttach(
              runtime,
              request,
              ApprovalDecision.cases.Allow.make({ remember: false })
            );

            const opening = runtime.runPromise(
              Effect.promise(() => capture.opened).pipe(Effect.timeout("10 seconds")),
              { signal: abort.signal }
            );

            await Promise.race([
              opening,
              running.then(() => {
                throw new Error("Attach settled before opening the inspector");
              }),
            ]);

            const profiles = await runtime.runPromise(
              Effect.flatMap(Profiles, (p) => p.list(TEST_SESSION))
            );

            expect(profiles.find((profile) => profile.pid === node.child.pid)?.status).toBe(
              "recording"
            );
          }

          if (phase === "turn ended") {
            await runtime.runPromise(
              commit([
                DomainEvent.cases.TurnEnded.make({
                  turn: patchTurn(turn(0), {
                    status: "completed",
                    endedAt: turn(0).startedAt,
                  }),
                }),
              ])
            );
          } else abort.abort();

          expect((await running)._tag).toBe("Failure");

          if (phase === "pending") {
            expect(capture.calls).not.toHaveBeenCalled();
            expect((await node.ready()).url).toBeNull();
          } else expect((await node.workerExited()).url).toBeNull();
          expect(
            await runtime.runPromise(Effect.flatMap(Profiles, (p) => p.list(TEST_SESSION)))
          ).toEqual([]);
          expect(node.child.exitCode).toBeNull();
          expect(
            await runtime.runPromise(
              Effect.flatMap(EventStore, (s) =>
                Effect.map(s.model, (m) => m.sessions.get(TEST_SESSION)!.pending.size)
              )
            )
          ).toBe(0);
        } finally {
          abort.abort();
          await running;
        }
      } finally {
        capture.calls.mockRestore();
        await node.stop();
      }
    }),
  nativeTimeout
);

native(
  "bootstrap injection is independent of trace availability and skips user exports, plan and reviewer sessions",
  () =>
    withProfiles(async ({ runtime, addSession }) => {
      const plan = await addSession("readonly", { mode: "plan" });
      const reviewer = await addSession("reviewer", { origin: "reviewer" });
      await runtime.runPromise(
        Effect.gen(function* () {
          const traces = yield* TraceRuntime;

          // ENG-702: another process holding the receiver's port must not cost attach its bootstrap.
          yield* traces.setAvailability(
            TraceAvailability.cases.Unavailable.make({
              code: "EADDRINUSE",
              message: "Traces is unavailable: port 4319 is in use.",
              owner: null,
            })
          );
          const unavailable = yield* traces.environment(TEST_SESSION, {});
          expect(unavailable.NODE_OPTIONS).toContain("--import");
          expect(unavailable.POLARIS_PROFILE_TOKEN?.length).toBe(64);
          expect(unavailable.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
          yield* traces.setAvailability(TraceAvailability.cases.Listening.make({}));

          for (const id of [plan, reviewer])
            expect((yield* traces.environment(id, {})).NODE_OPTIONS).toBeUndefined();
          expect(
            (yield* traces.environment(TEST_SESSION, {
              OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:1000",
            })).NODE_OPTIONS
          ).toBeUndefined();

          const env = yield* traces.environment(TEST_SESSION, {
            NODE_OPTIONS: "--max-old-space-size=256",
          });

          expect(env.NODE_OPTIONS).toContain("--max-old-space-size=256 --import");
          expect(env.POLARIS_PROFILE_TOKEN?.length).toBe(64);
        })
      );
    })
);
