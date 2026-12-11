/**
 * Tear model of one iOS Simulator connection (14-10, ADR 0143), through the real module: frames,
 * broken batches, decoder failures, socket drops and admission from any open, current or stale,
 * with retries and liveness on a fake clock, reconnect and dispose, and batches landing late on a
 * stale open. The model counts the drops.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { connectSimulator, type SimulatorConnection, type SimulatorStatus } from "./connection.ts";
import {
  AVCC,
  barrierId,
  endVideo,
  fakeCanvas,
  type FakeClock,
  fakeClock,
  type FakeTransport,
  fakeTransport,
  installVideoDecoder,
  IOS_SAYS,
  pushVideo,
} from "./connection.testing.ts";
import { RETRY_MS } from "./stream.ts";

interface App {
  readonly transport: FakeTransport;
  readonly clock: FakeClock;
  readonly codecs: ReturnType<typeof installVideoDecoder>;
  readonly connection: SimulatorConnection;
  readonly statuses: Array<SimulatorStatus>;
  /** Drops of the current open since the stream was last live or reconnected. */
  drops: number;
  readonly life: { disposed: boolean; reportedAfterDispose: number };
  /** Late batches on a stale open that changed what the connection reported or opened. */
  lateChanges: number;
  /** Per socket: messages it had been sent before the hub admitted input on it. */
  readonly beforeAdmit: Map<number, number>;
}

/** `which`: the newest feed or socket (the current open, if any) or the one before it. */
type Which = "newest" | "older";

type Act =
  | { readonly op: "frame"; readonly which: Which }
  | { readonly op: "broken"; readonly which: Which }
  | { readonly op: "invalid"; readonly which: Which }
  | { readonly op: "end"; readonly which: Which }
  | { readonly op: "decoderError"; readonly which: Which }
  | { readonly op: "open"; readonly which: Which }
  | { readonly op: "admit"; readonly which: Which }
  | { readonly op: "config"; readonly which: Which; readonly unavailable: boolean }
  | { readonly op: "answer"; readonly which: Which; readonly ok: boolean }
  | { readonly op: "close"; readonly which: Which; readonly code: number }
  /** A batch already in flight when its feed was stopped: it lands on a stale open. */
  | { readonly op: "late"; readonly broken: boolean }
  | { readonly op: "press" }
  | { readonly op: "advance"; readonly ms: number }
  | { readonly op: "reconnect" }
  | { readonly op: "dispose" };

interface Snap {
  readonly openVideos: number;
  readonly openSockets: number;
  readonly pendingRetries: number;
  readonly phase: SimulatorStatus["phase"] | null;
  readonly stalledOffLive: number;
  readonly drops: number;
  readonly disposed: boolean;
  readonly reportedAfterDispose: number;
  readonly sentBeforeAdmit: number;
  readonly lateChanges: number;
}

const pick = <T>(list: ReadonlyArray<T>, which: Which) => list.at(which === "newest" ? -1 : -2);

/** The newest feed is the current open exactly while it hasn't been stopped. */
const isCurrent = (app: App, which: Which) =>
  which === "newest" && app.transport.openVideos().includes(app.transport.videos.at(-1)!);

const drop = (app: App, which: Which) => {
  if (!app.life.disposed && isCurrent(app, which)) app.drops += 1;
};

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const videoAct = (app: App, a: Extract<Act, { which: Which }>) => {
  const video = pick(app.transport.videos, a.which);

  if (video === undefined || video.stopped) return;

  switch (a.op) {
    case "frame":
      if (isCurrent(app, a.which)) app.drops = 0;

      return pushVideo(video, [AVCC.keyframe]);
    case "broken":
      // One batch, two failures: the decoder's, then the demuxer's. One drop.
      drop(app, a.which);

      return pushVideo(video, [AVCC.unreadable, AVCC.invalid]);
    case "invalid":
      drop(app, a.which);

      return pushVideo(video, [AVCC.invalid]);
    case "end":
      drop(app, a.which);

      return endVideo(video, null);
  }
};

const socketAct = (app: App, a: Extract<Act, { which: Which }>) => {
  const index = app.transport.sockets.length - (a.which === "newest" ? 1 : 2);
  const socket = app.transport.sockets[index];

  if (socket === undefined || socket.closed) return;

  switch (a.op) {
    case "open":
      return socket.sink.open();
    case "admit":
      if (!app.beforeAdmit.has(index)) app.beforeAdmit.set(index, socket.sent.length);

      return socket.sink.message(IOS_SAYS.admitted);
    case "config":
      return socket.sink.message(IOS_SAYS.config(a.unavailable));
    case "answer": {
      const id = socket.sent.map(barrierId).findLast((b) => b !== null);

      return id == null ? undefined : socket.sink.message(IOS_SAYS.barrier(id, a.ok));
    }

    case "close":
      drop(app, a.which);
      socket.closed = true;

      return socket.sink.closed(a.code, "");
  }
};

const connection = host<App, Act, null, Snap>({
  open() {
    const transport = fakeTransport(false);
    const clock = fakeClock();
    const codecs = installVideoDecoder();
    const statuses: Array<SimulatorStatus> = [];
    const life = { disposed: false, reportedAfterDispose: 0 };

    return {
      transport,
      clock,
      codecs,
      statuses,
      drops: 0,
      lateChanges: 0,
      life,
      beforeAdmit: new Map(),
      connection: connectSimulator({
        transport,
        clock,
        target: { port: 1, token: "t", id: "iphone-17", platform: "ios" },
        canvas: fakeCanvas(),
        status: (status) => {
          statuses.push(status);

          if (life.disposed) life.reportedAfterDispose += 1;
        },
      }),
    };
  },
  async act(app, a) {
    switch (a.op) {
      case "frame":
      case "broken":
      case "invalid":
      case "end":
        videoAct(app, a);
        break;
      case "decoderError": {
        const decoder = pick(app.codecs.decoders, a.which);

        if (decoder !== undefined && decoder.state !== "closed") {
          drop(app, a.which);
          decoder.error("The decoder stopped.");
        }

        break;
      }

      case "open":
      case "admit":
      case "config":
      case "answer":
      case "close":
        socketAct(app, a);
        break;
      case "late": {
        const video = app.transport.videos.at(-2);
        const before = [app.statuses.length, app.transport.videos.length, app.clock.pending()];

        if (video !== undefined)
          video.sink.bytes(a.broken ? [AVCC.unreadable, AVCC.invalid] : [AVCC.keyframe]);

        const after = [app.statuses.length, app.transport.videos.length, app.clock.pending()];

        if (after.some((n, i) => n !== before[i])) app.lateChanges += 1;

        break;
      }

      case "press":
        app.connection.button("home");
        break;
      case "advance":
        app.clock.advance(a.ms);
        break;
      case "reconnect":
        if (!app.life.disposed) app.drops = 0;
        app.connection.reconnect();
        break;
      case "dispose":
        app.connection.dispose();
        app.life.disposed = true;
        break;
    }

    await settle();

    return null;
  },
  observe: (app) => ({
    openVideos: app.transport.openVideos().length,
    openSockets: app.transport.openSockets().length,
    pendingRetries: app.clock.pending(),
    phase: app.statuses.at(-1)?.phase ?? null,
    stalledOffLive: app.statuses.filter((s) => s.stalled && s.phase !== "live").length,
    drops: app.drops,
    disposed: app.life.disposed,
    reportedAfterDispose: app.life.reportedAfterDispose,
    sentBeforeAdmit: [...app.beforeAdmit.values()].reduce((n, m) => n + m, 0),
    lateChanges: app.lateChanges,
  }),
  close(app) {
    app.connection.dispose();
    app.codecs.restore();
  },
});

const both = (make: (which: Which) => Act, weight: number) => [
  choice<Act>(make("newest"), weight * 2),
  choice<Act>(make("older"), weight),
];

export default test<Act, Record<string, never>, { connection: typeof connection }>({
  id: "simulator-connection",
  maxSteps: 30,
  hosts: { connection },
  state: () => ({}),
  choices(): Choice<Act>[] {
    return [
      ...both((which) => ({ op: "frame", which }), 3),
      ...both((which) => ({ op: "broken", which }), 2),
      ...both((which) => ({ op: "invalid", which }), 1),
      ...both((which) => ({ op: "end", which }), 1),
      ...both((which) => ({ op: "decoderError", which }), 1),
      ...both((which) => ({ op: "open", which }), 2),
      ...both((which) => ({ op: "admit", which }), 2),
      ...both((which) => ({ op: "config", which, unavailable: true }), 1),
      ...both((which) => ({ op: "config", which, unavailable: false }), 1),
      ...both((which) => ({ op: "answer", which, ok: true }), 2),
      ...both((which) => ({ op: "answer", which, ok: false }), 1),
      ...both((which) => ({ op: "close", which, code: 1013 }), 1),
      choice<Act>({ op: "late", broken: true }, 1),
      choice<Act>({ op: "late", broken: false }, 1),
      choice<Act>({ op: "press" }, 2),
      choice<Act>({ op: "advance", ms: 300 }, 2),
      choice<Act>({ op: "advance", ms: 2500 }, 3),
      choice<Act>({ op: "advance", ms: 9000 }, 1),
      choice<Act>({ op: "reconnect" }, 1),
      choice<Act>({ op: "dispose" }, 1),
    ];
  },
  act(w, a) {
    w.hosts.connection.send(a);
  },
  check(w) {
    const s = w.snapshots.connection;
    const most = s.disposed ? 0 : 1;

    expect(s.openVideos <= most, "at-most-one-video-stream-is-open").toEqual(true);
    expect(s.openSockets <= most, "at-most-one-input-socket-is-open").toEqual(true);
    expect(s.pendingRetries <= most, "at-most-one-retry-is-pending").toEqual(true);
    expect(s.stalledOffLive, "input-reads-stalled-only-while-live").toEqual(0);
    expect(s.reportedAfterDispose, "a-disposed-connection-reports-nothing").toEqual(0);
    expect(s.sentBeforeAdmit, "no-input-goes-before-the-hub-admits-it").toEqual(0);
    expect(s.lateChanges, "a-late-batch-on-a-stale-open-changes-nothing").toEqual(0);

    if (!s.disposed)
      expect(s.phase === "failed", "the-stream-fails-exactly-when-every-retry-is-spent").toEqual(
        s.drops > RETRY_MS.length
      );
  },
});
