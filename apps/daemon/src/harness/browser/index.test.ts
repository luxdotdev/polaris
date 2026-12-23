import { expectPrivate } from "../../secrets/privacy.testing.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Duration, Effect, Exit, Fiber, Layer, Logger, ManagedRuntime, Scope } from "effect";
import { TestClock } from "effect/testing";
import { CdpRelay, CdpSessionNotLive } from "../../browser/cdpRelay.ts";
import {
  AgentBrowser,
  type AgentBrowserInstaller,
  type InstallPolicy,
  type InstalledAgentBrowser,
} from "../../install/agentBrowser/index.ts";
import { BrowserMcp, type BrowserMcpServer, browserSessionName } from "./index.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const SESSION = SessionId.make("s1");

const URL = "ws://127.0.0.1:4100/browser/s1/s3cret-token";

const dirs: string[] = [];

const scopes: Array<Scope.Closeable> = [];

const runtimes: Array<ManagedRuntime.ManagedRuntime<BrowserMcp, never>> = [];

afterEach(async () => {
  for (const scope of scopes.splice(0).reverse())
    await Effect.runPromise(Scope.close(scope, Exit.void));

  for (const runtime of runtimes.splice(0)) await runtime.dispose();

  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

const relay = (issue: CdpRelay["Service"]["issue"]) =>
  Layer.succeed(CdpRelay)(CdpRelay.of({ issue, revoke: () => Effect.void }));

const relaying = relay(() => Effect.succeed({ url: URL }));

const harness = (
  relayLayer: Layer.Layer<CdpRelay>,
  installed: InstalledAgentBrowser | null = { binary: "/opt/ab" },
  installer?: AgentBrowserInstaller,
  policy: InstallPolicy = { attemptTimeoutMs: 5_000, retryDelaysMs: [] },
  setupTimeout: Duration.Input = "5 seconds"
) => {
  const dir = newTempDir("browser-mcp-");
  dirs.push(dir);
  const logs: string[] = [];
  const logger = Logger.make((entry) => logs.push(Logger.formatSimple.log(entry)));

  const runtime = ManagedRuntime.make(
    BrowserMcp.layerAt(() => join(dir, "sessions"), { setupTimeout }).pipe(
      Layer.provide(
        Layer.mergeAll(
          relayLayer,
          installer === undefined
            ? AgentBrowser.layerAt(installed)
            : AgentBrowser.layerWith(
                () => ({ root: "/nonexistent", platform: "test" }),
                installer,
                policy
              )
        )
      ),
      Layer.provideMerge(Logger.layer([logger]))
    )
  );

  runtimes.push(runtime);

  /** Opens the session's server in a scope the caller closes. */
  const open = async () => {
    const scope = Effect.runSync(Scope.make());
    scopes.push(scope);

    const server = await runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* BrowserMcp).forSession(SESSION);
      }).pipe(Scope.provide(scope))
    );

    return { server, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
  };

  /** Builds the layer, as the Daemon does at start. */
  const start = () => runtime.runPromise(Effect.void);

  return { open, start, logs, dir, runtime };
};

const configOf = (server: BrowserMcpServer | null) => server?.env["AGENT_BROWSER_CONFIG"] ?? "";

describe("browserSessionName", () => {
  // A Constellation worker's id: the full id overflowed agent-browser's 103-byte socket path.
  const worker = SessionId.make(`mcp:${"1168a9f4".repeat(8)}:A2:worker`);

  test("a long session id gets a short name agent-browser accepts, stable and distinct", () => {
    const name = browserSessionName(worker);

    expect(name).toMatch(/^polaris-[0-9a-f]{16}$/);
    expect(`/Users/a-long-user-name/.agent-browser/${name}.sock`.length).toBeLessThan(104);
    expect(browserSessionName(SessionId.make(String(worker)))).toBe(name);
    expect(browserSessionName(SessionId.make(`${worker}2`))).not.toBe(name);
  });
});

describe("BrowserMcp", () => {
  test("the relay URL reaches agent-browser through a private config file, never argv or env", async () => {
    const h = harness(relaying);
    const { server, close } = await h.open();

    expect(server?.command).toBe(process.execPath);
    expect(server?.args.slice(-2)).toEqual(["mcp-browser", "/opt/ab"]);
    expect(server?.env).toMatchObject({
      AGENT_BROWSER_SESSION: browserSessionName(SESSION),
      AGENT_BROWSER_IDLE_TIMEOUT_MS: "600000",
    });
    expect(JSON.stringify(server)).not.toContain("s3cret-token");
    expect(await Bun.file(configOf(server)).json()).toEqual({ cdp: URL });
    expectPrivate(configOf(server), "file");
    await close();
    expect(existsSync(configOf(server))).toBe(false);
  });

  test("at start a live session's config gets its rotated URL and a gone session's is removed", async () => {
    const live = SessionId.make("live session");
    const fresh = "ws://127.0.0.1:4200/browser/live%20session/rotated";

    const h = harness(
      relay((sessionId) =>
        sessionId === live
          ? Effect.succeed({ url: fresh })
          : Effect.fail(new CdpSessionNotLive({ sessionId, presence: "archived" }))
      )
    );

    const sessions = join(h.dir, "sessions");
    mkdirSync(sessions);
    writeFileSync(join(sessions, "live%20session.json"), '{"cdp":"ws://127.0.0.1:4100/stale"}');
    writeFileSync(join(sessions, "gone.json"), '{"cdp":"ws://127.0.0.1:4100/stale"}');
    writeFileSync(join(sessions, "live%20session.json.0123456789abcdef.tmp"), "");
    await h.start();

    expect(readdirSync(sessions)).toEqual(["live%20session.json"]);
    expect(await Bun.file(join(sessions, "live%20session.json")).json()).toEqual({ cdp: fresh });
    expectPrivate(join(sessions, "live%20session.json"), "file");
  });

  test("the config stays while another open of the session still holds it", async () => {
    const h = harness(relaying);
    const first = await h.open();
    const second = await h.open();

    await first.close();
    expect(existsSync(configOf(second.server))).toBe(true);
    await second.close();
    expect(existsSync(configOf(second.server))).toBe(false);
  });

  test("the relay stub's defect leaves the session without Browser tools instead of failing it", async () => {
    const h = harness(CdpRelay.layerStub);
    const { server } = await h.open();

    expect(server).toBeNull();
    expect(h.logs.join("\n")).toContain("session s1: no Browser tools");
    expect(existsSync(join(h.dir, "sessions"))).toBe(false);
  });

  test("a missing agent-browser leaves the session without Browser tools", async () => {
    const { server } = await harness(relaying, null).open();

    expect(server).toBeNull();
  });

  test("a relay error naming its URL is logged without the token", async () => {
    const h = harness(relay(() => Effect.die(new Error(`refused ${URL}`))));
    await h.open();

    expect(h.logs.join("\n")).toContain("/browser/s1/<redacted>");
    expect(h.logs.join("\n")).not.toContain("s3cret-token");
  });

  test("sessions share one background install and get the Browser once it lands", async () => {
    let installs = 0;
    const installDone = Promise.withResolvers<InstalledAgentBrowser>();
    let installed: InstalledAgentBrowser | null = null;

    const h = harness(relaying, null, {
      onDisk: async () => installed,
      install: () => {
        installs += 1;

        return installDone.promise.then((done) => {
          installed = done;

          return done;
        });
      },
    });

    const [first, second] = await Promise.all([h.open(), h.open()]);

    expect([first.server, second.server]).toEqual([null, null]);
    expect(installs).toBe(1);
    expect(h.logs.join("\n")).toContain("later sessions get the Browser");
    installDone.resolve({ binary: "/opt/ab" });
    await installDone.promise;
    await Promise.resolve();
    await Promise.resolve();
    const third = await h.open();

    expect(third.server?.args.at(-1)).toBe("/opt/ab");
    expect(installs).toBe(1);
  });

  test("a failed install is reported and tried again by the next session", async () => {
    let installs = 0;
    const firstFailed = Promise.withResolvers<void>();

    const h = harness(relaying, null, {
      onDisk: async () => null,
      install: async () => {
        installs += 1;

        if (installs === 1) queueMicrotask(() => firstFailed.resolve());

        throw new Error("HTTP 503");
      },
    });

    await h.open();
    await firstFailed.promise;
    await Promise.resolve();
    await Promise.resolve();
    const { server } = await h.open();

    expect(server).toBeNull();
    expect(installs).toBe(2);
    expect(h.logs.join("\n")).toContain("installing agent-browser failed (HTTP 503)");
  });

  test("a relay that never answers can't hold the session's open past the setup bound", async () => {
    const dir = newTempDir("browser-mcp-");
    dirs.push(dir);
    const logs: string[] = [];
    const logger = Logger.make((entry) => logs.push(Logger.formatSimple.log(entry)));

    const layer = BrowserMcp.layerAt(() => join(dir, "sessions"), {
      setupTimeout: "10 seconds",
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          relay(() => Effect.never),
          AgentBrowser.layerAt({ binary: "/opt/ab" })
        )
      ),
      Layer.provideMerge(Logger.layer([logger]))
    );

    const server = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const browser = yield* BrowserMcp;
          const opening = yield* Effect.forkChild(browser.forSession(SESSION));
          yield* Effect.yieldNow;
          yield* TestClock.adjust("10 seconds");

          return yield* Fiber.join(opening);
        })
      ).pipe(Effect.provide(layer), Effect.provide(TestClock.layer()))
    );

    expect(server).toBeNull();
    expect(logs.join("\n")).toContain("setting up the Browser took too long");
  });

  test("a stalled download is cancelled and retried", async () => {
    const signals: AbortSignal[] = [];
    const secondRejected = Promise.withResolvers<void>();

    const h = harness(
      relaying,
      null,
      {
        onDisk: async () => null,
        install: (options) => {
          const index = signals.push(options.signal!);

          const attempt = new Promise<InstalledAgentBrowser>((_, reject) => {
            options.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
          });

          if (index === 2) void attempt.catch(() => secondRejected.resolve());

          return attempt;
        },
      },
      { attemptTimeoutMs: 25, retryDelaysMs: [5] }
    );

    await h.open();
    await secondRejected.promise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    await h.open();

    expect(signals.slice(0, 2).every((signal) => signal.aborted)).toBe(true);
    expect(h.logs.join("\n")).toContain("installing agent-browser failed (timed out after 0 min)");
    expect(signals).toHaveLength(3);
  }, 60_000);
});
