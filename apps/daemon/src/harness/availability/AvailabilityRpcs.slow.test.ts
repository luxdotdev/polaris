import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Capability,
  HARNESS_CATALOGUE,
  HarnessAvailability,
  HostHarnesses,
} from "@polaris/protocol";
import {
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { Headers } from "effect/http";
import { Rpc, RpcMessage, RpcTest } from "effect/rpc";
import { ClientCapabilities } from "../../engine/clientCapabilities.ts";
import { ConnectionUserAccess } from "../../userAccess/connection.ts";
import { TestClock } from "effect/testing";
import {
  Availability,
  HarnessSignIn,
  REFUSAL_PROBE_COOLDOWN,
  SIGN_IN_REFUSED,
  STALE_AFTER,
} from "./Availability.ts";
import { AvailabilityRpcs, AvailabilityRpcsLive } from "./AvailabilityRpcs.ts";
import { runProbe } from "./probe.ts";
import { bunFake, shellFake, shPath } from "../testing/shellFake.ts";
import { isRunning } from "../../platform/processes.ts";
import { processStatus } from "../../platform/processTable.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

/** A Host with a fake `codex` whose sign-in the test flips; `claude` isn't installed. */
const fakeHost = () => {
  const root = newTempDir("polaris-availability-rpc-");
  dirs.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  const counter = join(root, "probes");
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(bin);
  const signedIn = join(root, "signed-in");
  const hold = join(root, "hold");
  const started = join(root, "started");
  const release = join(root, "release");

  shellFake(
    bin,
    "codex",
    `if [ "$1" = "--version" ]; then
  if [ -e "${shPath(hold)}" ]; then
    echo x > "${shPath(started)}"
    while [ -e "${shPath(started)}" ] && [ ! -e "${shPath(release)}" ]; do :; done
  fi
  echo x >> "${shPath(counter)}"; echo 'codex-cli 0.158.0'; exit 0
fi
if [ -e "${shPath(signedIn)}" ]; then exit 0; fi
echo 'Not logged in' >&2; exit 1`
  );

  return {
    env: { HOME: home, PATH: bin },
    signIn: () => writeFileSync(signedIn, ""),
    /** Holds the next `--version` probe until `release()` is called. */
    gate: () => writeFileSync(hold, ""),
    waitStarted: async () => {
      while (!existsSync(started)) await Bun.sleep(10);
    },
    release: () => writeFileSync(release, ""),
    probes: async () =>
      (await Bun.file(counter).exists()) ? (await Bun.file(counter).text()).length / 2 : 0,
  };
};

const statuses = (report: { harnesses: ReadonlyArray<{ harness: string; status: string }> }) =>
  Object.fromEntries(report.harnesses.map((h) => [h.harness, h.status]));

/** Runs `body` against the handlers, on a Host with `env`. */
const run = <A, E>(
  env: Record<string, string>,
  body: Effect.Effect<A, E, Scope.Scope | Availability | HarnessSignIn>
) =>
  Effect.runPromise(
    Effect.scoped(body).pipe(Effect.provide(Availability.layer({ env, bench: false })))
  );

/** Muse's status on this Host: Windows Hosts never run it. */
const museStatus = (elsewhere: "ready" | "unknown") =>
  process.platform === "win32" ? "not-installed" : elsewhere;

const client = RpcTest.makeClient(AvailabilityRpcs).pipe(Effect.provide(AvailabilityRpcsLive));

const request = (holds: boolean, id: number) => ({
  client: new Rpc.ServerClient(id).annotate(ConnectionUserAccess, {
    holds: () => holds,
    refused: () => !holds,
  }),
  requestId: RpcMessage.RequestId(1),
  headers: Headers.empty,
});

const ask = (holds = true, id = 1, refresh = false) =>
  Effect.flatMap(AvailabilityRpcs.accessHandler("harness.availability"), (handler) =>
    handler({ refresh }, request(holds, id)).pipe(
      Effect.map(Schema.decodeUnknownSync(HostHarnesses))
    )
  ).pipe(Effect.provide(AvailabilityRpcsLive));

const force = (holds = true, id = 1) => ask(holds, id, true);

const userWatch = Stream.unwrap(
  Effect.map(AvailabilityRpcs.accessHandler("harness.watchAvailability"), (handler) => {
    const stream = handler({}, request(true, 1));

    if (!Stream.isStream(stream)) throw new Error("Expected availability stream");

    const decode = Schema.decodeUnknownSync(HostHarnesses);

    return stream.pipe(Stream.map((report) => decode(report)));
  }).pipe(Effect.provide(AvailabilityRpcsLive))
);

test("a probe that times out cannot report success from partial stdout", async () => {
  const host = fakeHost();
  const argv = [process.execPath, "-e", 'console.log("SUCCESS"); await Bun.sleep(15_000)'];

  expect(await Effect.runPromise(runProbe(argv, host.env, 200))).toMatchObject({
    exitCode: null,
    stdout: "",
    failure: "timed out",
  });
});

// A killed orphan can briefly be a zombie on POSIX; it can no longer do work.
const isLive = (pid: number) => processStatus(pid)?.dead === false;

test.skipIf(process.platform === "win32")(
  "a probe timeout escalates when a grandchild ignores SIGTERM",
  async () => {
    const host = fakeHost();

    const grandchild = `
    const { renameSync, writeFileSync } = require("node:fs");
    process.on("SIGTERM", () => writeFileSync("term-received", "yes"));
    writeFileSync("grandchild-pid.tmp", String(process.pid));
    renameSync("grandchild-pid.tmp", "grandchild-pid");
    await Bun.sleep(12_000);
  `;

    const helper = `await Bun.spawn([process.execPath, "-e", ${JSON.stringify(grandchild)}]).exited`;
    const root = `await Bun.spawn([process.execPath, "-e", ${JSON.stringify(helper)}], { stdout: "inherit", stderr: "inherit" }).exited`;
    const argv = [process.execPath, "-e", root];
    let pid: number | undefined;

    try {
      expect(await Effect.runPromise(runProbe(argv, host.env))).toMatchObject({
        exitCode: null,
      });
      pid = Number(readFileSync(join(host.env.HOME, "grandchild-pid"), "utf8"));
      expect(pid).toBeGreaterThan(0);

      while (isLive(pid)) await Bun.sleep(10);
      expect(isLive(pid)).toBe(false);
      expect(readFileSync(join(host.env.HOME, "term-received"), "utf8")).toBe("yes");
    } finally {
      if (pid !== undefined && pid > 0 && isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  },
  60_000
);

describe("harness.availability", () => {
  test.each(["read", "watch"] as const)(
    "a %s without user access receives unknown when cold and never probes",
    async (method) => {
      const host = fakeHost();

      const report = await run(
        host.env,
        Effect.flatMap(client, (rpc) =>
          method === "read"
            ? rpc["harness.availability"]({ refresh: false })
            : rpc["harness.watchAvailability"]({}).pipe(
                Stream.runHead,
                Effect.map(Option.getOrThrow)
              )
        )
      );

      expect(statuses(report)).toMatchObject({ codex: "unknown", claude: "unknown" });
      expect(await host.probes()).toBe(0);
    }
  );

  test.each(["read", "watch"] as const)(
    "a stale %s without user access only receives the cached report",
    async (method) => {
      const host = fakeHost();
      await run(
        host.env,
        Effect.gen(function* () {
          const first = yield* force();
          const rpc = yield* client;
          host.signIn();
          yield* TestClock.adjust(STALE_AFTER);

          const report =
            method === "read"
              ? yield* rpc["harness.availability"]({ refresh: false })
              : yield* rpc["harness.watchAvailability"]({}).pipe(
                  Stream.runHead,
                  Effect.map(Option.getOrThrow)
                );

          expect(statuses(report)).toEqual(statuses(first));
          expect(report.checkedAt).toBe(first.checkedAt);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect(yield* Effect.promise(() => host.probes())).toBe(1);

          // A real authorized refresh afterwards proves the cache is still live and now probes.
          const refreshed = yield* force();
          expect(statuses(refreshed).codex).toBe("ready");
          expect(yield* Effect.promise(() => host.probes())).toBe(2);
        }).pipe(Effect.provide(TestClock.layer()))
      );
    },
    60_000
  );

  const unsupportedReaders: ReadonlyArray<
    readonly [name: string, announced: ReadonlyArray<Capability>, status: string]
  > = [
    ["an older Client", [], "not-installed"],
    ["one that announces it", ["harness.unsupported-status"], "unsupported"],
  ];

  test.each(unsupportedReaders)(
    "a Harness with no build for the Host, to %s, in reads and watches (ENG-1787)",
    async (_name, capabilities, status) => {
      const detail = "Muse Code isn't supported on Windows hosts.";

      const windows = new HostHarnesses({
        checkedAt: "2026-09-30T00:00:00.000Z",
        harnesses: [
          new HarnessAvailability({
            harness: "muse",
            status: "unsupported",
            version: null,
            minVersion: "1.4.28",
            olderThanTested: null,
            signInKind: null,
            detail,
            signInArgv: null,
          }),
        ],
      });

      const connection = request(true, 1);

      const asClient = {
        ...connection,
        client: connection.client.annotate(ClientCapabilities, capabilities),
      };

      const [read, watched] = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const ask = yield* AvailabilityRpcs.accessHandler("harness.availability");
            const watch = yield* AvailabilityRpcs.accessHandler("harness.watchAvailability");
            const reports = watch({}, asClient);

            if (!Stream.isStream(reports)) throw new Error("Expected availability stream");

            return [
              yield* ask({ refresh: false }, asClient),
              Option.getOrThrow(yield* Stream.runHead(reports)),
            ].map((report) => Schema.decodeUnknownSync(HostHarnesses)(report));
          })
        ).pipe(
          Effect.provide(AvailabilityRpcsLive),
          Effect.provide(
            Layer.succeed(Availability)({
              get: () => Effect.succeed(windows),
              changes: Stream.make(windows),
            })
          )
        )
      );

      for (const report of [read, watched])
        expect(report?.harnesses).toMatchObject([{ harness: "muse", status, detail }]);
    }
  );

  test("only user access receives the sign-in command in reads and watches", async () => {
    const host = fakeHost();
    shellFake(
      host.env.PATH,
      "fx",
      `if [ "$1" = "--version" ]; then echo 0.0.18; exit 0; fi
echo '{"connected_providers":[]}'`
    );
    shellFake(host.env.PATH, "agy", "echo 1.5.25");

    const [allowed, denied, passive] = await run(
      host.env,
      Effect.gen(function* () {
        const allowed = yield* force();
        const denied = yield* force(false);
        const rpc = yield* client;

        const passive = yield* rpc["harness.watchAvailability"]({}).pipe(
          Stream.runHead,
          Effect.map(Option.getOrThrow)
        );

        return [allowed, denied, passive] as const;
      })
    );

    for (const kind of ["fx", "antigravity"]) {
      expect(allowed.harnesses.find((row) => row.harness === kind)?.signInArgv?.[0]).toStartWith(
        host.env.PATH
      );

      for (const report of [denied, passive]) {
        expect(report.harnesses.find((row) => row.harness === kind)).toMatchObject({
          status: "needs-sign-in",
          signInArgv: null,
        });
      }
    }
  });

  test("only user access can refresh availability and reconnects share the same minimum interval", async () => {
    const host = fakeHost();

    const observed = await run(
      host.env,
      Effect.gen(function* () {
        const cold = yield* force(false);
        const coldCount = yield* Effect.promise(() => host.probes());
        const first = yield* force();
        host.signIn();
        yield* TestClock.adjust("59 seconds");
        const early = yield* force(true, 2);
        yield* TestClock.adjust("1 second");
        const denied = yield* force(false, 3);
        const before = yield* Effect.promise(() => host.probes());

        const fresh = yield* Effect.all([force(true, 4), force(true, 5), force(true, 6)], {
          concurrency: "unbounded",
        });

        const after = yield* Effect.promise(() => host.probes());

        return { cold, coldCount, first, early, denied, fresh, before, after };
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(statuses(observed.cold)).toMatchObject({ codex: "unknown", claude: "unknown" });
    expect(observed.coldCount).toBe(0);
    expect(observed.early).toEqual(observed.first);
    expect(statuses(observed.denied)).toEqual(statuses(observed.first));
    expect(observed.denied.checkedAt).toBe(observed.first.checkedAt);
    expect(observed.before).toBe(1);
    expect(observed.fresh.map((value) => statuses(value).codex)).toEqual([
      "ready",
      "ready",
      "ready",
    ]);
    expect(observed.after).toBe(2);
  });

  test("probes once, answers from the cache, probes again on refresh", async () => {
    const host = fakeHost();

    const [first, second, refreshed] = await run(
      host.env,
      Effect.gen(function* () {
        const rpc = yield* client;
        const first = yield* ask();
        const second = yield* rpc["harness.availability"]({ refresh: false });
        host.signIn();
        yield* TestClock.adjust(STALE_AFTER);
        const refreshed = yield* force();

        return [first, second, refreshed] as const;
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(first.harnesses.map((h) => h.harness)).toEqual(HARNESS_CATALOGUE.map((h) => h.kind));
    expect(first.harnesses.every((h) => h.connectedProviders === null)).toBe(true);
    expect(statuses(first)).toEqual({
      claude: "not-installed",
      codex: "needs-sign-in",
      opencode: "not-installed",
      antigravity: "not-installed",
      copilot: "not-installed",
      cursor: "not-installed",
      fx: "not-installed",
      muse: "not-installed",
    });
    expect(statuses(second)).toEqual(statuses(first));
    expect(second.checkedAt).toBe(first.checkedAt);
    expect(statuses(refreshed)).toEqual({
      claude: "not-installed",
      codex: "ready",
      opencode: "not-installed",
      antigravity: "not-installed",
      copilot: "not-installed",
      cursor: "not-installed",
      fx: "not-installed",
      muse: "not-installed",
    });
    expect(await host.probes()).toBe(2);
  });

  test.each([
    ["antigravity", "muse"] as const,
    ...(process.platform === "win32" ? [] : [["muse", "antigravity"] as const]),
  ])(
    "the first report doesn't wait on usage, and %s can settle while %s is still gated",
    async (released, gated) => {
      const host = fakeHost();
      const settledAs = { antigravity: "ready", muse: museStatus("ready") };
      const gatedAs = { antigravity: "unknown", muse: museStatus("unknown") };
      host.signIn();
      mkdirSync(join(host.env.HOME, ".gemini", "antigravity-cli"), { recursive: true });
      bunFake(
        host.env.PATH,
        "agy",
        `if (process.argv[2] === "--version") console.log("1.5.25");
         else {
           while (!(await Bun.file("release-antigravity").exists())) await Bun.sleep(15);
           console.log(JSON.stringify({ status: "SUCCESS" }));
         }`
      );

      bunFake(
        host.env.PATH,
        "muse",
        `if (process.argv[2] === "--version") console.log("Muse Code 1.4.28 (1.4.28-R10562.1)");
         else {
           while (!(await Bun.file("release-muse").exists())) await Bun.sleep(15);
           console.log("Tier: Muse Code Everyday Usage");
         }`
      );

      await run(
        host.env,
        Effect.gen(function* () {
          const rpc = yield* client;
          const first = yield* ask().pipe(Effect.timeoutOption("15 seconds"));
          expect(Option.map(first, statuses)).toMatchObject(
            Option.some({ codex: "ready", ...gatedAs })
          );

          const watch = rpc["harness.watchAvailability"]({});
          writeFileSync(join(host.env.HOME, `release-${released}`), "");

          const partial = yield* watch.pipe(
            Stream.filter((report) => statuses(report)[released] === "ready"),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.timeoutOption("15 seconds")
          );

          expect(Option.map(partial, statuses)).toMatchObject(
            Option.some({ codex: "ready", [released]: "ready", [gated]: gatedAs[gated] })
          );

          writeFileSync(join(host.env.HOME, `release-${gated}`), "");

          const settled = yield* watch.pipe(
            Stream.filter((report) => statuses(report)[gated] === settledAs[gated]),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.timeoutOption("15 seconds")
          );

          expect(Option.map(settled, statuses)).toMatchObject(
            Option.some({ codex: "ready", ...settledAs })
          );
        })
      );

      expect(await host.probes()).toBe(1);
    },
    60_000
  );

  test("a Remote Agent's read runs no usage check, and the user's next ask still does (ENG-1290)", async () => {
    const host = fakeHost();
    host.signIn();
    mkdirSync(join(host.env.HOME, ".gemini", "antigravity-cli"), { recursive: true });
    const checked = join(host.env.HOME, "usage-checked");
    shellFake(
      host.env.PATH,
      "agy",
      `if [ "$1" = "--version" ]; then echo 1.5.25; exit 0; fi
echo x >> "${shPath(checked)}"; echo '{"status":"SUCCESS"}'`
    );

    await run(
      host.env,
      Effect.gen(function* () {
        const availability = yield* Availability;

        const cold = yield* availability.get("without-usage");
        expect(statuses(cold)).toMatchObject({ codex: "ready", antigravity: "unknown" });

        // The user's refresh a moment later isn't held back by the Remote Agent's probe.
        const refreshed = yield* force();
        expect(statuses(refreshed)).toMatchObject({ codex: "ready", antigravity: "ready" });
        expect(readFileSync(checked, "utf8")).toBe("x\n");

        yield* TestClock.adjust(STALE_AFTER);
        const probes = yield* Effect.promise(() => host.probes());
        yield* availability.get("without-usage");

        const next = yield* availability.changes.pipe(
          Stream.filter((report) => report.checkedAt !== refreshed.checkedAt),
          Stream.runHead,
          Effect.map(Option.getOrThrow)
        );

        // What the user's probe learned stays, and no usage check ran for this one.
        expect(statuses(next)).toMatchObject({ codex: "ready", antigravity: "ready" });
        expect(yield* Effect.promise(() => host.probes())).toBe(probes + 1);
        yield* force(false);
        expect(readFileSync(checked, "utf8")).toBe("x\n");
      }).pipe(Effect.provide(TestClock.layer()))
    );
  }, 60_000);

  test("a refresh forgets a sign-in a Turn's provider refused (ENG-1153)", async () => {
    const host = fakeHost();
    host.signIn();

    const [refused, refreshed] = await run(
      host.env,
      Effect.gen(function* () {
        const rpc = yield* client;
        yield* ask();
        yield* (yield* HarnessSignIn).signInRefused("codex");
        const refused = yield* rpc["harness.availability"]({ refresh: false });
        const refreshed = yield* force();

        return [refused, refreshed] as const;
      })
    );

    expect(refused.harnesses.find((h) => h.harness === "codex")).toMatchObject({
      status: "needs-sign-in",
      detail: SIGN_IN_REFUSED,
    });
    expect(statuses(refreshed).codex).toBe("ready");
  });

  test("Client requests within the batch interval cannot trigger the sign-in recovery probe", async () => {
    const host = fakeHost();
    host.signIn();

    await run(
      host.env,
      Effect.gen(function* () {
        yield* ask();
        yield* (yield* HarnessSignIn).signInRefused("codex");
        expect(yield* Effect.promise(() => host.probes())).toBe(2);

        const read = yield* ask();
        const watch = yield* userWatch.pipe(Stream.runHead, Effect.map(Option.getOrThrow));
        const denied = yield* force(false);

        for (const report of [read, watch, denied]) {
          expect(report.harnesses.find((h) => h.harness === "codex")).toMatchObject({
            status: "needs-sign-in",
            detail: SIGN_IN_REFUSED,
          });
        }

        const refreshed = yield* force();
        expect(statuses(refreshed).codex).toBe("ready");
        expect(yield* Effect.promise(() => host.probes())).toBe(2);
      }).pipe(Effect.provide(TestClock.layer()))
    );
  });

  test("a burst of refusals probes once; another within the cooldown probes nothing (ENG-1153)", async () => {
    const host = fakeHost();
    host.signIn();

    const counts = await run(
      host.env,
      Effect.gen(function* () {
        const availability = yield* Availability;
        const signIn = yield* HarnessSignIn;
        // Each call returns once the probe it started, if any, is done.
        const settled = Effect.promise(() => host.probes());
        yield* availability.get(false);

        yield* Effect.all(
          Array.from({ length: 10 }, () => signIn.signInRefused("codex")),
          { concurrency: "unbounded" }
        );
        const afterBurst = yield* settled;

        yield* signIn.signInWorked("codex");
        yield* signIn.signInRefused("codex");
        const withinCooldown = yield* settled;

        yield* signIn.signInWorked("codex");
        yield* TestClock.adjust(REFUSAL_PROBE_COOLDOWN);
        yield* signIn.signInRefused("codex");
        const afterCooldown = yield* settled;

        return [afterBurst, withinCooldown, afterCooldown];
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(counts).toEqual([2, 2, 3]);
  });

  test("concurrent asks share one probe", async () => {
    const host = fakeHost();

    await run(
      host.env,
      Effect.all(
        Array.from({ length: 5 }, (_, id) => ask(true, id)),
        { concurrency: "unbounded" }
      )
    );

    expect(await host.probes()).toBe(1);
  });

  test.each([true, false])(
    "watch sends the cached report and refreshes (user access: %s)",
    async (holds) => {
      const host = fakeHost();

      const reports = await run(
        host.env,
        Effect.gen(function* () {
          const rpc = yield* client;
          const first = yield* Deferred.make<void>();

          const changes = holds ? userWatch : rpc["harness.watchAvailability"]({});

          const watching = yield* changes.pipe(
            Stream.tap(() => Deferred.succeed(first, undefined)),
            Stream.take(holds ? 2 : 3),
            Stream.runCollect,
            Effect.forkChild
          );

          yield* Deferred.await(first);

          if (!holds) yield* ask();
          host.signIn();
          yield* TestClock.adjust(STALE_AFTER);
          yield* force();

          return yield* Fiber.join(watching);
        }).pipe(Effect.provide(TestClock.layer()))
      );

      expect(reports.map((r) => statuses(r).codex)).toEqual(
        holds ? ["needs-sign-in", "ready"] : ["unknown", "needs-sign-in", "ready"]
      );

      const hasSignInCommand = (report: HostHarnesses) =>
        report.harnesses.some((row) => row.harness === "codex" && row.signInArgv !== null);

      expect(reports.map(hasSignInCommand)).toEqual(holds ? [true, true] : [false, false, false]);
      expect(await host.probes()).toBe(2);
    }
  );

  test("the bench Daemon reports Claude Code and Codex ready; the others are probed", async () => {
    const host = fakeHost();
    shellFake(host.env.PATH, "agy", "echo 1.5.21");

    const report = await Effect.runPromise(
      Effect.flatMap(Availability, (availability) => availability.get(false)).pipe(
        Effect.provide(Availability.layer({ env: host.env, bench: true }))
      )
    );

    expect(statuses(report)).toEqual({
      claude: "ready",
      codex: "ready",
      opencode: "not-installed",
      antigravity: "needs-sign-in",
      copilot: "not-installed",
      cursor: "not-installed",
      fx: "not-installed",
      muse: "not-installed",
    });
    expect(report.harnesses.find((h) => h.harness === "antigravity")?.version).toBe("1.5.21");
    expect(report.harnesses.find((h) => h.harness === "codex")?.version).toBe("bench");
    // The fake codex on PATH was never run: the bench stands in for it.
    expect(await host.probes()).toBe(0);
  });

  test("a caller interrupted mid-probe doesn't stop it, and nothing is poisoned", async () => {
    const host = fakeHost();
    host.gate();

    try {
      const [report, probes] = await run(
        host.env,
        Effect.gen(function* () {
          const availability = yield* Availability;
          // What the RPC server does when the first asker's Client goes away mid-probe.
          const first = yield* Effect.forkChild(availability.get(false));
          yield* Effect.promise(() => host.waitStarted());
          yield* Fiber.interrupt(first);
          host.release();
          const report = yield* availability.get(false);

          return [report, yield* Effect.promise(() => host.probes())] as const;
        })
      );

      expect(statuses(report)).toMatchObject({ codex: "needs-sign-in" });
      expect(probes).toBe(1);
    } finally {
      host.release();
    }
  }, 60_000);

  test("a watcher unsubscribing mid-probe leaves availability working for the next one", async () => {
    const host = fakeHost();
    host.gate();

    try {
      const [watched, asked] = await run(
        host.env,
        Effect.gen(function* () {
          const watching = yield* Effect.forkChild(Stream.runDrain(userWatch));
          yield* Effect.promise(() => host.waitStarted());
          yield* Fiber.interrupt(watching);
          host.release();
          const watched = yield* userWatch.pipe(Stream.take(1), Stream.runCollect);
          const rpc = yield* client;

          return [watched, yield* rpc["harness.availability"]({ refresh: false })] as const;
        })
      );

      expect(statuses(watched[0]!)).toMatchObject({ codex: "needs-sign-in" });
      expect(statuses(asked)).toMatchObject({ codex: "needs-sign-in" });
    } finally {
      host.release();
    }
  }, 60_000);

  test("a refresh during a probe joins it instead of starting another", async () => {
    const host = fakeHost();
    host.gate();

    try {
      const refreshed = await run(
        host.env,
        Effect.gen(function* () {
          const first = yield* Effect.forkChild(ask());
          yield* Effect.promise(() => host.waitStarted());
          host.signIn();
          const joined = yield* Effect.forkChild(force());
          yield* Effect.yieldNow;
          host.release();
          const refreshed = yield* Fiber.join(joined);
          yield* Fiber.join(first);

          return refreshed;
        })
      );

      expect(statuses(refreshed)).toMatchObject({ codex: "ready" });
      expect(await host.probes()).toBe(1);
    } finally {
      host.release();
    }
  }, 60_000);

  test("a sign-in after the report goes stale reaches the next ask that needs it current", async () => {
    const host = fakeHost();

    const [early, late, probes] = await run(
      host.env,
      Effect.gen(function* () {
        const availability = yield* Availability;
        yield* availability.get(false);
        host.signIn();
        yield* TestClock.adjust(Duration.subtract(STALE_AFTER, Duration.seconds(1)));
        const early = yield* availability.get("when-stale");
        yield* TestClock.adjust(Duration.seconds(1));
        const late = yield* availability.get("when-stale");

        return [early, late, yield* Effect.promise(() => host.probes())] as const;
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(statuses(early)).toMatchObject({ codex: "needs-sign-in" });
    expect(statuses(late)).toMatchObject({ codex: "ready" });
    expect(probes).toBe(2);
  });

  test("a stale report is answered at once, and the probe it starts reaches watchers", async () => {
    const host = fakeHost();

    const [answered, watched] = await run(
      host.env,
      Effect.gen(function* () {
        const availability = yield* Availability;
        yield* availability.get(false);
        host.signIn();
        yield* TestClock.adjust(STALE_AFTER);
        const answered = yield* availability.get(false);

        const watched = yield* availability.changes.pipe(
          Stream.filter((report) => statuses(report).codex === "ready"),
          Stream.take(1),
          Stream.runCollect
        );

        return [answered, watched] as const;
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(statuses(answered)).toMatchObject({ codex: "needs-sign-in" });
    expect(watched).toHaveLength(1);
  });
});
