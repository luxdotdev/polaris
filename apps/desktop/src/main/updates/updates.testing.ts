/** Test doubles at the boundary: the internet feed, and Squirrel reading the real loopback feed. */
import { EventEmitter } from "node:events";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FeedURLOptions } from "electron";
import { Schema } from "effect";
import type { AppUpdateView } from "../../shared/appUpdates.ts";
import {
  CHECK_INTERVAL_MS,
  createAppUpdates,
  HANDOVER_TIMEOUT_MS,
  type UpdateInput,
} from "./index.ts";

/** A loopback GET as Squirrel makes it; rejects when nothing listens. */
export const get = (url: string, method = "GET") =>
  new Promise<{ status: number; length: string | undefined; body: Uint8Array }>(
    (resolve, reject) => {
      request(url, { method }, (response) => {
        const chunks: Array<Buffer> = [];

        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            length: response.headers["content-length"],
            body: new Uint8Array(Buffer.concat(chunks)),
          })
        );
      })
        .on("error", reject)
        .end();
    }
  );

const text = (body: Uint8Array) => new TextDecoder().decode(body);

const MacFeed = Schema.Struct({ url: Schema.String, name: Schema.String, notes: Schema.String });

/** What Squirrel does with a feed: read the manifest, fetch the package it names, report. */
export class FakeSquirrel extends EventEmitter {
  feed: FeedURLOptions | null = null;
  checks = 0;
  installs = 0;
  /** The package bytes Squirrel was served, and the URLs it asked for. */
  received: Uint8Array | null = null;
  asked: Array<string> = [];
  rejects = false;
  /** Squirrel reads each package but reports it only on `finish`. */
  holds = false;
  private readonly held: Array<() => void> = [];
  /** The address Squirrel says it finished, when not the one it read. */
  claims: string | null = null;
  /** The newest operation has reported, or is held back with its package read. */
  done: Promise<void> = Promise.resolve();
  constructor(readonly platform: string = "darwin") {
    super();
  }
  getFeedURL() {
    return this.feed?.url ?? "";
  }
  setFeedURL(feed: FeedURLOptions) {
    this.feed = feed;
  }
  checkForUpdates() {
    this.checks++;
    this.done = this.read().catch(() => {
      // An app that closed no longer listens, and an unheard `error` would throw.
      if (this.listenerCount("error") > 0) this.emit("error", new Error("private Squirrel detail"));
    });
  }
  /** An operation held back reports the Update it read. */
  finish(which: "oldest" | "newest" = "oldest") {
    const report = which === "oldest" ? this.held.shift() : this.held.pop();

    if (report === undefined) throw new Error("Squirrel holds no operation back");
    report();
  }
  quitAndInstall() {
    this.installs++;
  }
  private report(notes: string, name: string, url: string) {
    const emit = () => {
      this.emit("update-downloaded", {}, notes, name, new Date(0), this.claims ?? url);
    };

    if (this.holds) this.held.push(emit);
    else emit();
  }
  private async get(url: string) {
    this.asked.push(url);
    const response = await get(url);

    if (response.status !== 200) throw new Error(`feed answered ${response.status}`);

    return response.body;
  }
  private async read() {
    const url = this.feed?.url ?? "";

    if (this.rejects) throw new Error("signature mismatch");

    if (this.platform === "win32") {
      const manifest = text(await this.get(`${url}/RELEASES?id=Polaris&localVersion=1.2.2`));
      const [, file = ""] = manifest.split(" ");
      this.received = await this.get(`${url}/${file}`);
      this.report("", "ignored", url);

      return;
    }

    const release = Schema.decodeUnknownSync(Schema.fromJsonString(MacFeed))(
      text(await this.get(url))
    );

    this.received = await this.get(release.url);
    this.report(release.notes, release.name, release.url);
  }
}

export interface Asset {
  readonly url: string;
  readonly bytes: Uint8Array;
  /** Bytes per chunk. */
  readonly chunk?: number;
  /** The connection drops once this many bytes of a response went out; cleared after one drop. */
  dropAfter?: number | null;
  /** The body stops after its first chunk until this resolves, for tests that act mid-download. */
  readonly rest?: Promise<unknown>;
  /** The server ignores Range and sends the whole file. */
  ignoreRange?: boolean;
  /** Names this version of the file; a resume asking for another one gets the whole file. */
  etag?: string;
}

export const bytesOf = (length: number) =>
  Uint8Array.from({ length }, (_, i) => (i * 31 + 7) % 251);

/** A server for one asset: Range-aware, chunked, and able to drop the connection. */
export const serveAsset = (asset: Asset, init: RequestInit): Response => {
  const asked = new Headers(init.headers);
  const range = /^bytes=(\d+)-$/.exec(asked.get("Range") ?? "");
  const etag = asset.etag ?? '"first"';
  const whole = range === null || asset.ignoreRange === true || asked.get("If-Range") !== etag;
  const start = whole ? 0 : Number(range[1]);

  if (start >= asset.bytes.length) return new Response(null, { status: 416 });
  const size = asset.chunk ?? 1000;
  const drop = asset.dropAfter ?? null;
  let at = start;
  asset.dropAfter = null;

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (at > start) await asset.rest;

      if (drop !== null && at - start >= drop) controller.error(new Error("connection reset"));
      else if (at >= asset.bytes.length) controller.close();
      else {
        controller.enqueue(asset.bytes.slice(at, at + size));
        at += size;
      }
    },
  });

  return new Response(body, {
    status: start === 0 ? 200 : 206,
    headers:
      start === 0
        ? { "Content-Length": String(asset.bytes.length), ETag: etag }
        : {
            ETag: etag,
            "Content-Range": `bytes ${start}-${asset.bytes.length - 1}/${asset.bytes.length}`,
          },
  });
};

/** Runs everything already due, so a step that wrongly doesn't wait has happened by now. */
export const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The updater's clock: a timer runs only when a test fires it. */
export const fakeTimers = () => {
  const timers = new Set<{ readonly run: () => void; readonly delay: number }>();

  return {
    schedule: (run: () => void, delay: number) => {
      const timer = { run, delay };

      timers.add(timer);

      return () => {
        timers.delete(timer);
      };
    },
    /** How many timers of this length are set. */
    count: (delay: number) => Array.from(timers).filter((timer) => timer.delay === delay).length,
    /** That much time passes: the one timer of this length runs. */
    fire: (delay: number) => {
      const due = Array.from(timers).filter((timer) => timer.delay === delay);

      if (due.length !== 1 || due[0] === undefined)
        throw new Error(`${due.length} timers of ${delay} ms are set, not one`);
      timers.delete(due[0]);
      due[0].run();
    },
  };
};

export const fixture = (
  patch: Partial<UpdateInput> & {
    readonly internet?: (url: string, init: RequestInit) => Promise<Response>;
  } = {},
  native = new FakeSquirrel(patch.platform)
) => {
  const timers = fakeTimers();
  const staged: Array<string> = [];
  const waiting = new Set<() => void>();
  const saves: Array<Parameters<UpdateInput["save"]>[0]> = [];
  const views: Array<AppUpdateView> = [];
  const requests: Array<{ url: string; headers: Headers }> = [];
  const home = mkdtempSync(join(tmpdir(), "polaris-updates-"));
  const { internet, ...input } = patch;

  /** Something the updater did is visible: whoever waits for it looks again. */
  const changed = () => {
    for (const look of waiting) look();
  };

  const updates = createAppUpdates({
    native,
    version: "0.4.0",
    installId: "c30721f9-24ca-48e4-bdb7-eb9dd579e65b",
    osVersion: "26.1",
    arch: "arm64",
    supported: true,
    blocked: false,
    automatic: true,
    lastCheckedAt: null,
    pendingDir: join(home, "pending-update"),
    bundle: "/Applications/Polaris.app",
    verify: () => Promise.resolve(true),
    progressIntervalMs: 0,
    fetch: (url, init) => {
      requests.push({ url, headers: new Headers(init.headers) });
      const answer = internet?.(url, init) ?? Promise.resolve(new Response(null, { status: 204 }));

      changed();

      return answer;
    },
    save: (value) => {
      saves.push(value);
    },
    publish: (view) => {
      views.push(view);
      changed();
    },
    onStaged: (version) => {
      staged.push(version);
      changed();
    },
    now: () => 1234,
    schedule: timers.schedule,
    ...input,
  });

  /** Resolves on the view, request or staged Update that makes `done` true. */
  const until = (done: () => boolean) =>
    new Promise<void>((resolve) => {
      const look = () => {
        if (!done()) return;
        waiting.delete(look);
        resolve();
      };

      waiting.add(look);
      look();
    });

  /** Nothing is asked or downloading any more, and Squirrel reported what it got or holds it back. */
  const settled = async () => {
    await updates.idle();
    await native.done;
  };

  return {
    native,
    updates,
    saves,
    views,
    requests,
    /** The Updates verified and served, in order; each then waits for Squirrel's slot. */
    staged,
    timers,
    until,
    settled,
    /** How many six-hour checks are armed, and that time passing. */
    armed: () => timers.count(CHECK_INTERVAL_MS),
    tick: () => timers.fire(CHECK_INTERVAL_MS),
    /** Squirrel's time limit passes; on macOS, a second one frees the slot. */
    lapse: () => timers.fire(HANDOVER_TIMEOUT_MS),
    pendingDir: join(home, "pending-update"),
    /** Checks now, and waits until that check has settled. */
    checked: async () => {
      updates.check();
      await settled();
    },
    cleanup: () => {
      updates.dispose();
      rmSync(home, { recursive: true, force: true });
    },
  };
};
