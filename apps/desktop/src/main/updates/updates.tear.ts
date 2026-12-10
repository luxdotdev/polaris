import { rmSync } from "node:fs";
import { join } from "node:path";
import type { FeedURLOptions } from "electron";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import type { AppUpdateChannel, AppUpdateView } from "../../shared/appUpdates.ts";
import { createAppUpdates, UPDATE_BASE_URL, type AppUpdates } from "./index.ts";
import { bytesOf, FakeSquirrel, serveAsset } from "./updates.testing.ts";
import { isNewer, versionFromAsset } from "./version.ts";

const HANDOVER_SENTINEL_MS = 77_777;

const VERSIONS = ["0.5.0", "0.6.0", "0.7.0"] as const;

type Version = (typeof VERSIONS)[number];

const zipUrl = (version: Version) =>
  `https://github.com/luxdotdev/polaris/releases/download/v${version}/Polaris-${version}-arm64-mac.zip`;

const feedUrl = (channel: AppUpdateChannel) =>
  channel === "nightly"
    ? `${UPDATE_BASE_URL}/api/update/darwin-arm64/0.4.0?channel=nightly`
    : `${UPDATE_BASE_URL}/api/update/darwin-arm64/0.4.0`;

interface Deferred<T = void> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

const deferred = <T = void>(): Deferred<T> => {
  let resolve!: (value: T) => void;

  const promise = new Promise<T>((res) => {
    resolve = res;
  });

  return { promise, resolve };
};

/** Small event bus so host actions await exact I/O milestones without polling timers. */
class Signal {
  private waiters: Array<() => void> = [];

  notify() {
    const list = this.waiters;
    this.waiters = [];

    for (const w of list) w();
  }

  wait(): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }
}

const waitFor = async (signal: Signal, pred: () => boolean) => {
  while (!pred()) await signal.wait();
};

const flushMicrotasks = async (n = 6) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

interface PendingTimer {
  readonly id: number;
  readonly fn: () => void;
  cancelled: boolean;
}

interface SquirrelOp {
  readonly id: number;
  readonly root: string;
  version: string;
  assetUrl: string;
  readonly readDone: Promise<void>;
  readonly gate: Deferred<void>;
  settled: boolean;
  /** The handover timeout armed for this operation; firing it while open makes it stale. */
  readonly abandonTimer: number | null;
  stale: boolean;
}

class ControlledSquirrel extends FakeSquirrel {
  readonly ops: Array<SquirrelOp> = [];
  private nextId = 1;
  activeHandover = false;
  holdActive = false;
  overlapViolation = false;
  throwNextCheck = false;
  checkCalls = 0;
  readonly onCheck: () => void;
  readonly lastTimer: () => number | null;

  constructor(onCheck: () => void, lastTimer: () => number | null) {
    super("darwin");
    this.onCheck = onCheck;
    this.lastTimer = lastTimer;
  }

  override setFeedURL(feed: FeedURLOptions) {
    super.setFeedURL(feed);
  }

  override checkForUpdates() {
    this.checkCalls++;

    if (this.activeHandover || this.holdActive) this.overlapViolation = true;

    if (this.throwNextCheck) {
      this.throwNextCheck = false;
      this.onCheck();
      throw new Error("squirrel rejected checkForUpdates");
    }

    this.activeHandover = true;
    const url = this.feed?.url ?? "";
    const root = url.replace(/\/feed$/, "");
    const gate = deferred<void>();
    const readSignal = deferred<void>();
    const origAsked = this.asked.length;

    const op: SquirrelOp = {
      id: this.nextId++,
      root,
      version: "",
      assetUrl: "",
      readDone: readSignal.promise,
      gate,
      settled: false,
      abandonTimer: this.lastTimer(),
      stale: false,
    };

    // FakeSquirrel reads `this.hold` right after fetching the loopback manifest and zip.
    let readRecorded = false;

    Object.defineProperty(this, "hold", {
      configurable: true,
      get: () => {
        if (!readRecorded) {
          readRecorded = true;
          const assetAsked = this.asked[origAsked + 1] ?? "";
          op.assetUrl = assetAsked;
          op.version = versionFromAsset(assetAsked) ?? "";
          readSignal.resolve();
        }

        return gate.promise;
      },
      set: () => undefined,
    });

    this.ops.push(op);
    this.onCheck();
    super.checkForUpdates();
    void this.done.finally(() => readSignal.resolve());
  }
}

interface PendingDownload {
  readonly id: number;
  readonly version: Version;
  readonly gate: Deferred<"ok" | "drop">;
  readonly aborted: () => boolean;
}

interface PendingFeed {
  readonly gate: Deferred<Version | "current" | "error">;
}

interface App {
  readonly updates: AppUpdates;
  readonly squirrel: ControlledSquirrel;
  readonly pendingDir: string;
  readonly timers: Array<PendingTimer>;
  readonly pendingFeeds: Array<PendingFeed>;
  readonly pendingDownloads: Array<PendingDownload>;
  readonly refusedVersions: Set<string>;
  readonly changed: Signal;
  publishCount: number;
  downloadQueuedCount: number;
  verifyCount: number;
  verifyPasses: boolean;
  stagedWaitingForHold: boolean;
  stagedThrowCheck: boolean;
  stagedVersion: Version | null;
  redownloadedRefusedWhileReady: string | null;
  disposed: boolean;
  readonly restoreTimers: () => void;
}

type Act =
  | { readonly op: "check" }
  | { readonly op: "finish-feed"; readonly outcome: Version | "current" | "error" }
  | {
      readonly op: "finish-download";
      readonly outcome: "ok" | "drop" | "bad-verify" | "throw-check";
    }
  | { readonly op: "squirrel-complete-own"; readonly which: "oldest" | "newest" }
  | { readonly op: "squirrel-complete-wrong-version"; readonly which: "oldest" | "newest" }
  | { readonly op: "squirrel-complete-foreign" }
  | { readonly op: "squirrel-complete-empty" }
  | { readonly op: "squirrel-error" }
  | { readonly op: "squirrel-not-available" }
  | { readonly op: "fire-timeout" }
  | { readonly op: "set-channel"; readonly channel: AppUpdateChannel }
  | { readonly op: "install" }
  | { readonly op: "dispose" };

/** A Squirrel operation that finished its own Update, and what the app had begun by then. */
interface Completion {
  readonly version: string;
  /** It was the operation in flight: not timed out, nothing newer handed over. */
  readonly current: boolean;
  /** No operation in flight and no download staging. */
  readonly nothingNewer: boolean;
  readonly failureVersion: string | null;
}

interface Reply {
  readonly completion: Completion | null;
  readonly installsBefore: number;
  readonly installsAfter: number;
  readonly readyBefore: string | null;
  readonly readyAfter: string | null;
}

interface Snap {
  readonly phase: AppUpdateView["phase"];
  readonly readyVersion: string | null;
  readonly availableVersion: string | null;
  readonly channel: AppUpdateChannel;
  readonly failureStage: string | null;
  readonly failureVersion: string | null;
  readonly disposed: boolean;
  readonly listenerCount: number;
  readonly openOps: number;
  readonly pendingTimers: number;
  readonly pendingFeeds: number;
  readonly pendingDownloads: number;
  readonly installs: number;
  readonly overlapViolation: boolean;
  readonly refusedVersions: ReadonlyArray<string>;
  readonly redownloadedRefusedWhileReady: string | null;
}

type TimerHandle = ReturnType<typeof setTimeout> | string | number | undefined;

const installTimerIntercept = (timers: Array<PendingTimer>) => {
  let nextId = 1;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const intercepted = new Map<TimerHandle, PendingTimer>();

  const wrappedSetTimeout = <A extends ReadonlyArray<unknown>>(
    fn: (...a: A) => void,
    delay?: number,
    ...args: A
  ) => {
    if (delay !== HANDOVER_SENTINEL_MS) return origSetTimeout(fn, delay, ...args);
    const entry: PendingTimer = { id: nextId++, fn: () => fn(...args), cancelled: false };
    const handle = origSetTimeout(() => undefined, 2_147_483_647);

    handle.unref();
    timers.push(entry);
    intercepted.set(handle, entry);

    return handle;
  };

  // SAFETY: `Object.assign` preserves `__promisify__` and forwards all non-sentinel delays.
  globalThis.setTimeout = Object.assign(wrappedSetTimeout, {
    __promisify__: origSetTimeout.__promisify__,
  }) as typeof setTimeout;

  // SAFETY: `TimerHandle` is the union of both Bun `Timer` and Node `Timeout` overloads.
  globalThis.clearTimeout = ((handle?: TimerHandle) => {
    const entry = intercepted.get(handle);

    if (entry !== undefined) {
      entry.cancelled = true;
      intercepted.delete(handle);
    }

    // SAFETY: `origClearTimeout` accepts every handle returned by `origSetTimeout` at runtime.
    origClearTimeout(handle);
  }) as typeof clearTimeout;

  return () => {
    for (const handle of intercepted.keys()) {
      // SAFETY: every key in `intercepted` was returned by `origSetTimeout`.
      origClearTimeout(handle);
    }

    intercepted.clear();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  };
};

const settleOp = (app: App, op: SquirrelOp, accepted: boolean) => {
  op.settled = true;

  if (app.disposed) return;

  if (!accepted) app.refusedVersions.add(op.version);

  if (op === app.squirrel.ops.at(-1)) {
    app.squirrel.activeHandover = false;
    app.squirrel.holdActive = false;
  }
};

const waitHeldHandover = async (app: App, checksBefore: number) => {
  if (!app.stagedWaitingForHold || app.squirrel.holdActive || app.disposed) return;
  const threw = app.stagedThrowCheck;
  const version = app.stagedVersion;
  app.stagedWaitingForHold = false;
  app.stagedThrowCheck = false;
  app.stagedVersion = null;
  await waitFor(
    app.changed,
    () =>
      app.squirrel.checkCalls > checksBefore ||
      app.updates.get().phase !== "downloading" ||
      app.disposed
  );
  await flushMicrotasks();

  if (threw && version !== null && app.squirrel.checkCalls > checksBefore) {
    app.refusedVersions.add(version);
  } else if (!threw && app.squirrel.checkCalls > checksBefore) {
    const newest = app.squirrel.ops.at(-1);

    if (newest !== undefined && !newest.settled) await newest.readDone;
  }
};

/** The operation Squirrel is working on for the app now, if any. */
const currentOp = (app: App) =>
  app.disposed ? undefined : app.squirrel.ops.findLast((o) => !o.settled && !o.stale);

const completionOf = (app: App, op: SquirrelOp): Completion => {
  const current = currentOp(app);
  const view = app.updates.get();

  return {
    version: op.version,
    current: op === current,
    nothingNewer: current === undefined && view.phase !== "downloading",
    failureVersion: view.failure?.version ?? null,
  };
};

const handleSquirrelEvent = async (
  app: App,
  action: Extract<
    Act,
    {
      readonly op:
        | "squirrel-complete-own"
        | "squirrel-complete-wrong-version"
        | "squirrel-complete-foreign"
        | "squirrel-complete-empty"
        | "squirrel-error"
        | "squirrel-not-available";
    }
  >
): Promise<Completion | null> => {
  const open = app.squirrel.ops.filter((o) => !o.settled);
  const pickNewest = "which" in action && action.which === "newest";
  const op = pickNewest ? open.at(-1) : open[0];

  if (op === undefined) return null;
  await op.readDone;
  const checksBefore = app.squirrel.checkCalls;

  if (action.op === "squirrel-complete-own") {
    const completion = app.disposed ? null : completionOf(app, op);

    settleOp(app, op, true);
    app.squirrel.emit("update-downloaded", {}, "", op.version, new Date(), op.assetUrl);
    await waitHeldHandover(app, checksBefore);

    return completion;
  }

  settleOp(app, op, false);

  if (action.op === "squirrel-complete-wrong-version")
    app.squirrel.emit(
      "update-downloaded",
      {},
      "",
      "0.4.9",
      new Date(),
      `${op.root}/Polaris-0.4.9-arm64-mac.zip`
    );
  else if (action.op === "squirrel-complete-foreign")
    app.squirrel.emit(
      "update-downloaded",
      {},
      "",
      op.version,
      new Date(),
      `http://127.0.0.1:9/foreign/Polaris-${op.version}-arm64-mac.zip`
    );
  else if (action.op === "squirrel-complete-empty")
    app.squirrel.emit("update-downloaded", {}, "", "", new Date(), "");
  else if (action.op === "squirrel-error") {
    // Node EventEmitter throws on unhandled `error` after `dispose()` removes all listeners.
    if (app.squirrel.listenerCount("error") > 0)
      app.squirrel.emit("error", new Error("squirrel refused"));
  } else app.squirrel.emit("update-not-available");

  await waitHeldHandover(app, checksBefore);

  return null;
};

const handleFeed = async (app: App, outcome: Version | "current" | "error") => {
  const next = app.pendingFeeds.shift();

  if (next === undefined) return;
  const dlQueuedBefore = app.downloadQueuedCount;
  const prevAvailable = app.updates.get().availableVersion;
  const prevPhase = app.updates.get().phase;

  next.gate.resolve(outcome);
  await flushMicrotasks(12);
  await new Promise<void>((resolve) => setImmediate(resolve));

  const nowView = app.updates.get();

  const startedNewStage =
    !app.disposed &&
    nowView.phase === "downloading" &&
    (prevPhase !== "downloading" || nowView.availableVersion !== prevAvailable);

  if (startedNewStage) {
    // A newer offer replaced an in-flight download, or began a new one: wait for fetchAsset.
    app.stagedWaitingForHold = false;
    await waitFor(
      app.changed,
      () =>
        app.downloadQueuedCount > dlQueuedBefore ||
        app.updates.get().phase !== "downloading" ||
        app.disposed
    );
  }
};

const handleDownload = async (app: App, outcome: "ok" | "drop" | "bad-verify" | "throw-check") => {
  const idx = app.pendingDownloads.findIndex((d) => !d.aborted());

  if (idx === -1) return;
  const [dl] = app.pendingDownloads.splice(idx, 1);

  if (dl === undefined) return;
  const checksBefore = app.squirrel.checkCalls;
  const verifyBefore = app.verifyCount;
  const dlQueuedBefore = app.downloadQueuedCount;

  app.verifyPasses = outcome !== "bad-verify";
  app.squirrel.throwNextCheck = outcome === "throw-check";
  dl.gate.resolve(outcome === "drop" ? "drop" : "ok");

  if (outcome === "drop" || outcome === "bad-verify") {
    await waitFor(
      app.changed,
      () =>
        app.updates.get().phase !== "downloading" ||
        app.downloadQueuedCount > dlQueuedBefore ||
        app.disposed
    );
    await flushMicrotasks();

    return;
  }

  if (app.squirrel.holdActive) {
    // Download verifies and starts loopback, then pauses at `nativeIdle` until hold releases.
    await waitFor(
      app.changed,
      () =>
        app.verifyCount > verifyBefore ||
        app.downloadQueuedCount > dlQueuedBefore ||
        app.updates.get().phase !== "downloading" ||
        app.disposed
    );

    if (app.verifyCount > verifyBefore) {
      // Yield past `stillNames` + `serveLocalFeed` so a missing `nativeIdle` surfaces now.
      await new Promise<void>((resolve) => setTimeout(resolve, 4));
      app.stagedWaitingForHold = app.squirrel.checkCalls === checksBefore;
      app.stagedThrowCheck = outcome === "throw-check";
      app.stagedVersion = dl.version;
    }

    return;
  }

  await waitFor(
    app.changed,
    () =>
      app.squirrel.checkCalls > checksBefore ||
      app.downloadQueuedCount > dlQueuedBefore ||
      app.updates.get().phase !== "downloading" ||
      app.disposed
  );
  await flushMicrotasks();

  if (outcome === "throw-check" && app.squirrel.checkCalls > checksBefore) {
    app.refusedVersions.add(dl.version);
  } else if (outcome !== "throw-check" && app.squirrel.checkCalls > checksBefore) {
    const newest = app.squirrel.ops.at(-1);

    if (newest !== undefined && !newest.settled) await newest.readDone;
  }
};

const handleTimeout = async (app: App) => {
  const timer = app.timers.find((t) => !t.cancelled);

  if (timer === undefined) return;
  const checksBefore = app.squirrel.checkCalls;
  timer.cancelled = true;

  for (const op of app.squirrel.ops)
    if (op.abandonTimer === timer.id && !op.settled) op.stale = true;
  const wasActive = app.squirrel.activeHandover;
  timer.fn();

  if (wasActive) {
    app.squirrel.activeHandover = false;
    app.squirrel.holdActive = true;
  } else {
    app.squirrel.holdActive = false;
  }

  await waitHeldHandover(app, checksBefore);
};

interface AppBox {
  current: App | null;
}

const updatesHost = host<App, Act, Reply, Snap>({
  open(ctx) {
    const pendingDir = join(ctx.dataDir, "pending-update");
    const timers: Array<PendingTimer> = [];
    const restoreTimers = installTimerIntercept(timers);
    const changed = new Signal();

    const squirrel = new ControlledSquirrel(
      () => changed.notify(),
      () => timers.at(-1)?.id ?? null
    );

    const pendingFeeds: Array<PendingFeed> = [];
    const pendingDownloads: Array<PendingDownload> = [];
    const refusedVersions = new Set<string>();
    const box: AppBox = { current: null };
    let nextDownloadId = 1;

    const fetchFeed = () => {
      const gate = deferred<Version | "current" | "error">();
      pendingFeeds.push({ gate });
      changed.notify();

      return gate.promise.then((outcome) => {
        if (outcome === "current") return new Response(null, { status: 204 });

        if (outcome === "error") return new Response("fail", { status: 503 });

        return Response.json({ url: zipUrl(outcome), name: outcome, notes: "" });
      });
    };

    const fetchAsset = (url: string, init: RequestInit) => {
      const version = VERSIONS.find((v) => zipUrl(v) === url);

      if (version === undefined) return Promise.reject(new Error(`unexpected url ${url}`));

      if (
        box.current !== null &&
        box.current.updates.get().readyVersion !== null &&
        refusedVersions.has(version)
      )
        box.current.redownloadedRefusedWhileReady = version;

      const gate = deferred<"ok" | "drop">();

      pendingDownloads.push({
        id: nextDownloadId++,
        version,
        gate,
        aborted: () => init.signal?.aborted ?? false,
      });

      if (box.current !== null) box.current.downloadQueuedCount++;
      changed.notify();

      const aborted = new Promise<"aborted">((resolve) => {
        if (init.signal?.aborted) resolve("aborted");
        else init.signal?.addEventListener("abort", () => resolve("aborted"), { once: true });
      });

      return Promise.race([gate.promise, aborted]).then((outcome) => {
        if (outcome === "aborted") throw new Error("aborted");

        return serveAsset(
          {
            url,
            bytes: bytesOf(64 + version.length),
            chunk: 64,
            dropAfter: outcome === "drop" ? 32 : null,
          },
          init
        );
      });
    };

    const updates = createAppUpdates({
      native: squirrel,
      version: "0.4.0",
      installId: "c30721f9-24ca-48e4-bdb7-eb9dd579e65b",
      osVersion: "26.1",
      arch: "arm64",
      supported: true,
      blocked: false,
      automatic: false,
      lastCheckedAt: null,
      pendingDir,
      bundle: "/Applications/Polaris.app",
      handoverTimeoutMs: HANDOVER_SENTINEL_MS,
      progressIntervalMs: 0,
      verify: () => {
        if (box.current !== null) box.current.verifyCount++;
        changed.notify();

        return Promise.resolve(box.current?.verifyPasses ?? true);
      },
      fetch: (url, init) =>
        url === feedUrl("stable") || url === feedUrl("nightly")
          ? fetchFeed()
          : fetchAsset(url, init),
      save: () => undefined,
      publish: () => {
        if (box.current !== null) box.current.publishCount++;
        changed.notify();
      },
      now: () => 1234,
      schedule: () => () => undefined,
    });

    const app: App = {
      updates,
      squirrel,
      pendingDir,
      timers,
      pendingFeeds,
      pendingDownloads,
      refusedVersions,
      changed,
      publishCount: 0,
      downloadQueuedCount: 0,
      verifyCount: 0,
      verifyPasses: true,
      stagedWaitingForHold: false,
      stagedThrowCheck: false,
      stagedVersion: null,
      redownloadedRefusedWhileReady: null,
      disposed: false,
      restoreTimers,
    };

    box.current = app;

    return app;
  },

  async act(app, action) {
    const installsBefore = app.squirrel.installs;
    const readyBefore = app.updates.get().readyVersion;
    let completion: Completion | null = null;

    if (action.op === "check") {
      app.updates.check();
      await flushMicrotasks();
    } else if (action.op === "finish-feed") {
      await handleFeed(app, action.outcome);
    } else if (action.op === "finish-download") {
      await handleDownload(app, action.outcome);
    } else if (action.op === "fire-timeout") {
      await handleTimeout(app);
    } else if (action.op === "set-channel") {
      app.stagedWaitingForHold = false;
      app.stagedThrowCheck = false;
      app.stagedVersion = null;
      app.updates.setChannel(action.channel);
      await flushMicrotasks();
    } else if (action.op === "install") {
      app.updates.install();
    } else if (action.op === "dispose") {
      app.disposed = true;
      app.stagedWaitingForHold = false;
      app.updates.dispose();
      app.squirrel.activeHandover = false;
      app.squirrel.holdActive = false;
      app.changed.notify();
      await flushMicrotasks();
    } else {
      completion = await handleSquirrelEvent(app, action);
    }

    return {
      completion,
      installsBefore,
      installsAfter: app.squirrel.installs,
      readyBefore,
      readyAfter: app.updates.get().readyVersion,
    };
  },

  observe(app) {
    const view = app.updates.get();

    return {
      phase: view.phase,
      readyVersion: view.readyVersion,
      availableVersion: view.availableVersion,
      channel: view.channel,
      failureStage: view.failure?.stage ?? null,
      failureVersion: view.failure?.version ?? null,
      disposed: app.disposed,
      listenerCount:
        app.squirrel.listenerCount("update-downloaded") +
        app.squirrel.listenerCount("error") +
        app.squirrel.listenerCount("update-not-available"),
      openOps: app.squirrel.ops.filter((o) => !o.settled).length,
      pendingTimers: app.timers.filter((t) => !t.cancelled).length,
      pendingFeeds: app.pendingFeeds.length,
      pendingDownloads: app.pendingDownloads.filter((d) => !d.aborted()).length,
      installs: app.squirrel.installs,
      overlapViolation: app.squirrel.overlapViolation,
      refusedVersions: [...app.refusedVersions].sort(),
      redownloadedRefusedWhileReady: app.redownloadedRefusedWhileReady,
    };
  },

  async close(app) {
    app.disposed = true;
    app.updates.dispose();
    app.changed.notify();

    for (const op of app.squirrel.ops) op.gate.resolve();

    for (const f of app.pendingFeeds) f.gate.resolve("current");

    for (const d of app.pendingDownloads) d.gate.resolve("drop");
    await flushMicrotasks();
    app.restoreTimers();
    rmSync(app.pendingDir, { recursive: true, force: true });
  },
});

export default test<Act, undefined, { updates: typeof updatesHost }>({
  id: "desktop-app-updates",
  maxSteps: 28,
  hosts: { updates: updatesHost },

  choices(w): Choice<Act>[] {
    const s = w.snapshots.updates;

    const out: Choice<Act>[] = [
      choice<Act>({ op: "check" }, s.pendingFeeds === 0 ? 5 : 1),
      choice<Act>({ op: "set-channel", channel: s.channel === "stable" ? "nightly" : "stable" }, 2),
      choice<Act>({ op: "install" }, 1),
    ];

    if (s.pendingFeeds > 0) {
      out.push(
        choice<Act>({ op: "finish-feed", outcome: "0.5.0" }, 4),
        choice<Act>({ op: "finish-feed", outcome: "0.6.0" }, 4),
        choice<Act>({ op: "finish-feed", outcome: "0.7.0" }, 2),
        choice<Act>({ op: "finish-feed", outcome: "current" }, 1),
        choice<Act>({ op: "finish-feed", outcome: "error" }, 1)
      );
    }

    if (s.pendingDownloads > 0) {
      out.push(
        choice<Act>({ op: "finish-download", outcome: "ok" }, 8),
        choice<Act>({ op: "finish-download", outcome: "drop" }, 1),
        choice<Act>({ op: "finish-download", outcome: "bad-verify" }, 1),
        choice<Act>({ op: "finish-download", outcome: "throw-check" }, 1)
      );
    }

    if (s.openOps > 0) {
      out.push(
        choice<Act>({ op: "squirrel-complete-own", which: "oldest" }, 2),
        choice<Act>({ op: "squirrel-complete-own", which: "newest" }, 1),
        choice<Act>({ op: "squirrel-complete-wrong-version", which: "oldest" }, 1),
        choice<Act>({ op: "squirrel-complete-foreign" }, 1),
        choice<Act>({ op: "squirrel-complete-empty" }, 1),
        choice<Act>({ op: "squirrel-error" }, 2),
        choice<Act>({ op: "squirrel-not-available" }, 1)
      );
    }

    if (s.pendingTimers > 0) out.push(choice<Act>({ op: "fire-timeout" }, 4));

    if (!s.disposed && w.step >= 12) out.push(choice<Act>({ op: "dispose" }, 1));

    return out;
  },

  act(w, action) {
    w.hosts.updates.send(action);
  },

  reply(_w, sent, raw) {
    // SAFETY: `updatesHost.act` always returns `Reply`.
    const r = raw as Reply;

    if (sent.action.op === "install") {
      if (r.readyBefore === null)
        expect(r.installsAfter, "install-ignored-when-not-ready").toEqual(r.installsBefore);
      else expect(r.installsAfter, "install-runs-when-ready").toEqual(r.installsBefore + 1);
    }

    if (r.readyAfter !== r.readyBefore)
      assert(
        r.completion !== null && r.completion.version === r.readyAfter,
        "ready-only-from-a-completed-operation",
        `readyVersion became ${String(r.readyAfter)} on ${sent.action.op}`
      );

    const c = r.completion;

    if (c !== null) {
      const becomesReady =
        c.current || (c.nothingNewer && c.failureVersion === c.version) ? c.version : r.readyBefore;

      expect(
        r.readyAfter,
        c.current ? "current-completion-makes-it-ready" : "stale-completion-ready-if-nothing-newer"
      ).toEqual(becomesReady);
    }

    if (r.readyBefore !== null)
      assert(
        r.readyAfter !== null &&
          (r.readyAfter === r.readyBefore || isNewer(r.readyAfter, r.readyBefore)),
        "ready-version-never-downgrades",
        `readyVersion went from ${r.readyBefore} to ${String(r.readyAfter)}`
      );
  },

  check(w) {
    const s = w.snapshots.updates;

    assert(!s.overlapViolation, "at-most-one-squirrel-op", "two Squirrel operations overlapped");

    if (s.disposed) expect(s.listenerCount, "dispose-removes-listeners").toEqual(0);

    if (s.phase === "ready")
      assert(
        s.readyVersion !== null,
        "ready-phase-has-version",
        "ready phase without readyVersion"
      );

    assert(
      s.redownloadedRefusedWhileReady === null,
      "refused-not-redownloaded-while-ready",
      `refused version ${s.redownloadedRefusedWhileReady} downloaded again while ready`
    );
  },
});
