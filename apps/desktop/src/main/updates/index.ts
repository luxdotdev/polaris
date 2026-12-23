import type { AutoUpdater, Event } from "electron";
import type { AppUpdateChannel, AppUpdateFailure, AppUpdateView } from "../../shared/appUpdates.ts";
import { scheduleTimer, type Schedule } from "./clock.ts";
import type { LocalFeed } from "./localFeed.ts";
import { updateFeedUrl } from "./platform.ts";
import { macRelease, windowsRelease, type OfferedUpdate } from "./release.ts";
import { clearPending, stageUpdate, type Staged, type Verify } from "./stage.ts";
import { isNewer, versionFromAsset } from "./version.ts";

export { versionFromAsset, versionFromNuget } from "./version.ts";

export const UPDATE_BASE_URL = "https://polaris.lux.dev";

export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** The feed looks a Release up on GitHub before it answers. */
const FEED_TIMEOUT_MS = 15_000;

/** Squirrel reads the Update from loopback and unpacks it; longer than this is a failure. */
export const HANDOVER_TIMEOUT_MS = 5 * 60_000;

/** Progress reaches About, the native menu and the K menu at most this often. */
export const PROGRESS_INTERVAL_MS = 500;

type UpdateHeaders = {
  "X-Polaris-macOS-Version"?: string;
  "X-Polaris-Windows-Version"?: string;
  "X-Polaris-Install-ID"?: string;
};

export interface UpdateInput {
  readonly native: Pick<
    AutoUpdater,
    "on" | "removeListener" | "setFeedURL" | "checkForUpdates" | "quitAndInstall"
  >;
  readonly version: string;
  readonly installId: string;
  readonly osVersion: string;
  readonly platform?: string;
  readonly firstRun?: boolean;
  /** The feed check and the download; the app passes `internetFetch`. */
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly arch: string;
  readonly supported: boolean;
  readonly blocked: boolean;
  readonly automatic: boolean;
  /** The persisted Channel; Stable when never chosen. */
  readonly channel?: AppUpdateChannel;
  readonly lastCheckedAt: number | null;
  /** Where a download waits until Squirrel has it (`<userData>/pending-update`). */
  readonly pendingDir: string;
  /** The running app, whose signer a macOS Update must share. */
  readonly bundle: string;
  /** The platform's check of a finished download; tests replace it. */
  readonly verify?: Verify;
  readonly progressIntervalMs?: number;
  /** The Update is verified and served; it goes to Squirrel now, or once a quiet one frees the slot. */
  readonly onStaged?: (version: string) => void;
  /** The package's request, which refuses a redirect off https; the app passes `downloadFetch`. */
  readonly download?: (url: string, init: RequestInit) => Promise<Response>;
  readonly save: (change: {
    automaticAppUpdates?: boolean;
    appUpdateLastCheckedAt?: number;
    appUpdateChannel?: AppUpdateChannel;
  }) => void;
  readonly publish: (view: AppUpdateView) => void;
  readonly now?: () => number;
  /** Every timer the updater sets: checks, Squirrel's time limit and a silent download server. */
  readonly schedule?: Schedule;
}

/** One Squirrel operation, in flight from `checkForUpdates` until its terminal event or timeout. */
interface Handover {
  readonly version: string;
  readonly feed: LocalFeed;
  readonly cancelTimeout: () => void;
}

/** One download, from the feed's answer until its handover or its end; a newer one replaces it. */
interface Staging {
  readonly version: string;
  readonly abort: AbortController;
  done: Promise<void>;
}

/** The address Squirrel names is under this handover's own unguessable feed. */
const names = (handover: Handover, url: string) => `${url}/`.startsWith(`${handover.feed.root}/`);

export const createAppUpdates = (input: UpdateInput) => {
  const platform = input.platform ?? "darwin";
  const windows = platform === "win32";
  const now = input.now ?? Date.now;
  const schedule = input.schedule ?? scheduleTimer;
  const abort = new AbortController();
  let cancelTimer: (() => void) | null = null;
  let handover: Handover | null = null;
  let staging: Staging | null = null;
  /** A feed request is in flight. */
  let asking = false;
  /** The newest Release a check has offered, which a newer one may pass over. */
  let offered: string | null = null;
  /** Releases Squirrel refused this run; while an older one is ready, they aren't downloaded again. */
  const refused = new Set<string>();
  /** Timed out and never ended, oldest first: each may still send its one terminal event. */
  const stale: Array<Handover> = [];
  /** Set while the newest stale operation still keeps Squirrel's one slot. */
  let hold: (() => void) | null = null;
  const wakes = new Set<() => void>();
  /** A download dropped by a Channel change, until it has stopped. */
  let leaving: Promise<void> = Promise.resolve();
  /** Each check, from its request to its download's handover or end. */
  const running = new Set<Promise<void>>();
  let disposed = false;

  let view: AppUpdateView = {
    phase: input.supported && input.blocked ? "blocked" : "idle",
    version: input.version,
    availableVersion: null,
    readyVersion: null,
    download: null,
    failure: null,
    automatic: input.automatic,
    channel: input.channel ?? "stable",
    lastCheckedAt: input.lastCheckedAt,
    installId: input.installId,
    osVersion: input.osVersion,
    platform,
    arch: input.arch,
    supported: input.supported,
  };

  const change = (patch: Partial<AppUpdateView>) => {
    if (disposed) return;
    view = { ...view, ...patch };
    input.publish(view);
  };

  const arm = () => {
    cancelTimer?.();
    cancelTimer = null;

    // Checks continue while an Update is ready: a newer Release replaces it (ENG-975).
    if (disposed || !view.supported || input.blocked || !view.automatic) return;
    cancelTimer = schedule(() => {
      cancelTimer = null;
      check();
      arm();
    }, CHECK_INTERVAL_MS);
  };

  /** The feed answered (or didn't): the moment "last checked" names. */
  const checked = () => {
    const lastCheckedAt = now();
    input.save({ appUpdateLastCheckedAt: lastCheckedAt });

    return lastCheckedAt;
  };

  const settle = (patch: Partial<AppUpdateView>) => {
    change({ download: null, replaces: null, skipped: null, ...patch });
    arm();
  };

  /** A Release Squirrel already has stays ready, and installable, through a newer one's failure. */
  const fail = (failure: AppUpdateFailure, patch: Partial<AppUpdateView> = {}) =>
    settle({ phase: view.readyVersion === null ? "failed" : "ready", failure, ...patch });

  const endHandover = () => {
    const ended = handover;

    handover = null;
    ended?.cancelTimeout();
    void ended?.feed.close();

    return ended;
  };

  /** The slot is free: Squirrel may be given the next feed. */
  const release = () => {
    hold?.();
    hold = null;

    for (const wake of wakes) wake();
  };

  /**
   * Squirrel went quiet: the Update failed and its operation keeps the slot. A macOS completion
   * names its feed, so there the slot frees after one more timeout. Squirrel.Windows names
   * nothing, so there only its own terminal event (or a restart) frees it.
   */
  const abandon = () => {
    const ended = endHandover();

    if (ended === null) return;
    stale.push(ended);
    hold?.();
    hold = windows ? () => undefined : schedule(release, HANDOVER_TIMEOUT_MS);
    fail({ stage: windows ? "install" : "verify", version: ended.version, percent: null });
  };

  const ready = (version: string) => {
    clearPending(input.pendingDir);
    settle({ phase: "ready", readyVersion: version, failure: null });
  };

  /** A stale operation ended. Its Update is ready if Squirrel finished it and nothing newer began. */
  const endStale = (ended: Handover, completed: boolean) => {
    if (ended === stale.at(-1)) release();
    stale.splice(stale.indexOf(ended), 1);

    if (handover !== null || staging !== null || view.failure?.version !== ended.version) return;

    if (completed) ready(ended.version);
    // The slot is free again, so the row offers "Try again" instead of a restart.
    else if (view.failure.stage === "install")
      fail({ stage: "verify", version: ended.version, percent: null });
  };

  const end = (ended: Handover, completed: boolean) => {
    if (!completed) refused.add(ended.version);

    if (ended !== handover) {
      endStale(ended, completed);

      return;
    }

    endHandover();

    if (completed) ready(ended.version);
    else fail({ stage: "verify", version: ended.version, percent: null });
  };

  /** Squirrel ends operations in the order it was given them: an unnamed event is the oldest's. */
  const oldest = () => stale[0] ?? handover;

  /** `error` and `update-not-available` name nothing. */
  const failedHandover = () => {
    const ended = oldest();

    if (ended !== null) end(ended, false);
  };

  const downloaded = (_event: Event, _notes: string, _name: string, _date: Date, url?: string) => {
    const address = url ?? "";
    const named = [...stale, handover].find((one) => one != null && names(one, address));

    if (address !== "" && named != null) {
      end(named, windows || versionFromAsset(address) === named.version);

      return;
    }

    const ended = oldest();

    // Only Squirrel.Windows may finish without naming what; anything else proves nothing.
    if (ended !== null) end(ended, windows && address === "");
  };

  /** Resolves once no stale operation keeps Squirrel's slot, or the download is replaced. */
  const nativeIdle = (signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (hold === null || signal.aborted) {
        resolve();

        return;
      }

      const wake = () => {
        wakes.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };

      wakes.add(wake);
      signal.addEventListener("abort", wake);
    });

  /** Publishes the first and last byte counts, and one in between every interval. */
  const progress = (version: string, mine: Staging) => {
    const interval = input.progressIntervalMs ?? PROGRESS_INTERVAL_MS;
    let last = Number.NEGATIVE_INFINITY;

    return (receivedBytes: number, totalBytes: number | null) => {
      const at = now();

      if (staging !== mine) return;

      if (receivedBytes !== totalBytes && at - last < interval) return;
      last = at;
      change({ download: { version, receivedBytes, totalBytes } });
    };
  };

  const download = async (update: OfferedUpdate, mine: Staging, signal: AbortSignal) => {
    const staged = await stageUpdate({
      platform,
      update,
      dir: input.pendingDir,
      bundle: input.bundle,
      fetch: input.download ?? input.fetch,
      signal,
      onProgress: progress(update.version, mine),
      verify: input.verify,
      schedule,
    }).catch((): Staged => ({ ok: false, stage: "download", percent: null }));

    // Squirrel runs one operation at a time: a new feed waits for a quiet one to end or lapse.
    if (staged.ok) {
      input.onStaged?.(update.version);
      await nativeIdle(signal);
    }

    if (disposed || staging !== mine) {
      if (staged.ok) void staged.feed.close();

      return;
    }

    staging = null;

    if (!staged.ok) {
      fail({ stage: staged.stage, version: update.version, percent: staged.percent });

      return;
    }

    const started: Handover = {
      version: update.version,
      feed: staged.feed,
      cancelTimeout: schedule(abandon, HANDOVER_TIMEOUT_MS),
    };

    handover = started;

    try {
      input.native.setFeedURL({ url: staged.feed.url });
      input.native.checkForUpdates();
    } catch {
      // The call that threw is this operation's end, whatever older one may still answer.
      end(started, false);
    }
  };

  /** Downloads the offered Release; one still downloading waits to stop first, then its files go. */
  const stage = (update: OfferedUpdate) => {
    const previous = staging;
    const replaces = previous?.version ?? view.readyVersion;

    const skipped =
      offered !== null && offered !== replaces && isNewer(offered, view.version) ? offered : null;

    const mine: Staging = {
      version: update.version,
      abort: new AbortController(),
      done: Promise.resolve(),
    };

    const signal = AbortSignal.any([abort.signal, mine.abort.signal]);

    previous?.abort.abort();
    staging = mine;
    offered = update.version;
    change({
      phase: "downloading",
      availableVersion: update.version,
      download: { version: update.version, receivedBytes: 0, totalBytes: update.bytes },
      replaces,
      skipped,
      failure: null,
    });
    mine.done = (previous?.done ?? leaving).then(() =>
      signal.aborted ? undefined : download(update, mine, signal)
    );

    return mine.done;
  };

  /** The feed's answer. Only a Release newer than the one downloading or ready is downloaded. */
  const answered = (update: OfferedUpdate | "current" | null) => {
    const lastCheckedAt = checked();
    const newest = staging?.version ?? handover?.version ?? view.readyVersion;

    // Squirrel takes one Update at a time; a newer one waits for the next check.
    if (
      handover === null &&
      update !== null &&
      update !== "current" &&
      isNewer(update.version, newest ?? view.version) &&
      !(view.readyVersion !== null && refused.has(update.version))
    ) {
      change({ lastCheckedAt });

      return stage(update);
    }

    // A download or a ready Update keeps its row whatever this check found.
    if (newest !== null) change({ lastCheckedAt });
    else if (update === null)
      fail(
        { stage: "check", version: null, percent: null },
        { availableVersion: null, lastCheckedAt }
      );
    else settle({ phase: "current", availableVersion: null, failure: null, lastCheckedAt });

    return Promise.resolve();
  };

  /** The site's feed: an Update, `current` (204), or null when it couldn't be read. */
  const ask = async (headers: UpdateHeaders): Promise<OfferedUpdate | "current" | null> => {
    const feed = updateFeedUrl(UPDATE_BASE_URL, platform, input.arch, view.version, view.channel);

    try {
      const response = await input.fetch(feed, {
        headers,
        cache: "no-store",
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(FEED_TIMEOUT_MS)]),
      });

      if (response.status === 204) return "current";
      const parse = platform === "win32" ? windowsRelease : macRelease;

      return response.ok ? parse(await response.text(), response.headers) : null;
    } catch {
      return null;
    }
  };

  const check = (): AppUpdateView => {
    if (disposed || !view.supported || input.blocked) return view;

    // One feed request at a time, and none while Squirrel reads an Update.
    if (asking || handover !== null) return view;

    // Windows: a new Squirrel operation can't be told from the one that went quiet.
    if (windows && hold !== null) return view;

    // Squirrel sends no custom headers; this request carries the consent-controlled telemetry.
    const headers: UpdateHeaders =
      platform === "win32"
        ? { "X-Polaris-Windows-Version": view.osVersion }
        : { "X-Polaris-macOS-Version": view.osVersion };

    if (view.automatic) headers["X-Polaris-Install-ID"] = view.installId;

    // A download in progress or a ready Update keeps its row while the feed is asked.
    if (staging === null && view.readyVersion === null)
      change({ phase: "checking", availableVersion: null, failure: null });
    asking = true;
    const channel = view.channel;

    const run = ask(headers).then((update) => {
      asking = false;

      if (disposed) return undefined;

      // The Channel changed while the feed was asked: that answer is the other Channel's.
      if (channel !== view.channel) {
        check();

        return undefined;
      }

      return answered(update);
    });

    running.add(run);
    void run.finally(() => running.delete(run));

    return view;
  };

  input.native.on("update-not-available", failedHandover);
  input.native.on("error", failedHandover);
  input.native.on("update-downloaded", downloaded);

  return {
    get: () => view,
    /** Resolves once no check is asking, downloading or waiting for Squirrel's slot. */
    idle: async () => {
      while (running.size > 0) await Promise.allSettled(running);
    },
    check,
    start: () => {
      if (view.automatic && !input.firstRun) check();
      arm();
    },
    setAutomatic: (automatic: boolean) => {
      input.save({ automaticAppUpdates: automatic });
      change({ automatic });
      // A request already sent cannot be recalled; future manual checks omit the identity.
      arm();

      return view;
    },
    /** Leaving a Channel drops its download in progress, then asks the new Channel's feed. */
    setChannel: (channel: AppUpdateChannel) => {
      if (channel === view.channel) return view;
      input.save({ appUpdateChannel: channel });

      const left = staging;

      if (left !== null) {
        // The next download waits for this one to stop and clear its files.
        leaving = left.done;
        left.abort.abort();
        staging = null;
        offered = null;
      }

      change({ channel });

      if (left !== null)
        change({
          phase: view.readyVersion === null ? "idle" : "ready",
          download: null,
          replaces: null,
          skipped: null,
        });

      return check();
    },
    install: () => {
      if (view.readyVersion !== null) input.native.quitAndInstall();
    },
    dispose: () => {
      disposed = true;
      cancelTimer?.();
      abort.abort();
      endHandover();
      release();
      input.native.removeListener("update-not-available", failedHandover);
      input.native.removeListener("error", failedHandover);
      input.native.removeListener("update-downloaded", downloaded);
    },
  };
};

export type AppUpdates = ReturnType<typeof createAppUpdates>;
