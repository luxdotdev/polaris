/**
 * A session's preview under interleavings (11-8): live frames, the Host saying it has no live
 * capture, still replies landing late or failing, refreshes and the view switching sessions.
 */
import "../../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { SessionId } from "@polaris/protocol";
import { act as reactAct, cleanup, render } from "@testing-library/react";
import { createElement, useEffect } from "react";
import type { RequestOutput, Result } from "../../../../../shared/api.ts";
import { PreviewFeedItem } from "../../../../../shared/computerUseContract.ts";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { type PainterFactory, type SessionPreview, useSessionPreview } from "./usePreview.ts";

const SESSIONS = ["a", "b"] as const;

type Session = (typeof SESSIONS)[number];

/** Each frame's first byte names its session, so the canvas says whose frames it holds. */
const TAG: Record<Session, number> = { a: 0xa, b: 0xb };

type Still = Result<RequestOutput<"computerUse.preview.latest">>;

interface Painter {
  readonly pushed: Array<Uint8Array>;
  closed: boolean;
}

interface App {
  readonly painters: Array<Painter>;
  readonly held: Array<(result: Still | Promise<Still>) => void>;
  readonly bridge: ReturnType<typeof installFakeBridge>;
  readonly show: (s: Session, refresh: number) => void;
  shown: SessionPreview | null;
  frames: number;
}

type Act =
  | { readonly op: "frame" }
  | { readonly op: "noLive" }
  | { readonly op: "still"; readonly index: number; readonly reply: "image" | "none" | "throw" }
  | { readonly op: "show"; readonly s: Session; readonly refresh: number };

interface Snap {
  readonly painted: boolean;
  readonly empty: boolean;
  readonly live: boolean | null;
  readonly watching: boolean;
  readonly asked: number;
  /** The sessions whose frames an open painter holds. */
  readonly onCanvas: ReadonlyArray<number>;
}

const Probe = ({
  s,
  refresh,
  make,
  onShown,
}: {
  readonly s: Session;
  readonly refresh: number;
  readonly make: PainterFactory;
  readonly onShown: (preview: SessionPreview) => void;
}) => {
  const preview = useSessionPreview(
    { hostKey: "local", sessionId: SessionId.make(s), maxEdgePx: 720, refresh: String(refresh) },
    true,
    make
  );

  useEffect(() => {
    onShown(preview);
  });

  return createElement("canvas", { ref: preview.canvas });
};

const flush = () =>
  reactAct(async () => {
    for (let i = 0; i < 4; i++) await Promise.resolve();
  });

const openFeed = (app: App) =>
  app.bridge.feeds("computerUse.preview.watch").findLast((feed) => !feed.closed());

const imageOf = (s: Session, n: number) => ({
  bytes: new Uint8Array([TAG[s], n]),
  width: 1,
  height: 1,
  window: null,
  capturedAt: "2026-12-11T10:00:00.000Z",
});

let current: Session = "a";

const previewHost = host<App, Act, null, Snap>({
  async open() {
    cleanup();
    current = "a";
    const bridge = installFakeBridge();
    const held: App["held"] = [];

    bridge.answer(
      "computerUse.preview.latest",
      () => new Promise<Still>((resolve) => held.push(resolve))
    );

    const painters: Array<Painter> = [];

    const make: PainterFactory = () => {
      const made: Painter = { pushed: [], closed: false };

      painters.push(made);

      return {
        push: (bytes) => {
          if (!made.closed) made.pushed.push(bytes);
        },
        close: () => {
          made.closed = true;
        },
      };
    };

    const app: App = {
      painters,
      held,
      bridge,
      shown: null,
      frames: 0,
      show: () => undefined,
    };

    const onShown = (preview: SessionPreview) => {
      app.shown = preview;
    };

    const view = render(createElement(Probe, { s: "a", refresh: 0, make, onShown }));

    app.show = (s: Session, refresh: number) =>
      view.rerender(createElement(Probe, { s, refresh, make, onShown }));
    await flush();

    return app;
  },
  async act(app, a) {
    if (a.op === "frame")
      openFeed(app)?.listener.items([
        PreviewFeedItem.Frame({ image: imageOf(current, ++app.frames) }),
      ]);
    else if (a.op === "noLive") openFeed(app)?.listener.items([PreviewFeedItem.NoLive()]);
    else if (a.op === "show") {
      current = a.s;
      reactAct(() => app.show(a.s, a.refresh));
    } else {
      const [resolve] = app.held.splice(a.index, 1);

      if (a.reply === "image") resolve?.({ ok: true, value: imageOf(current, ++app.frames) });
      else if (a.reply === "none") resolve?.({ ok: true, value: null });
      else resolve?.(Promise.reject(new Error("bridge gone")));
    }

    await flush();

    return null;
  },
  observe: (app) => ({
    painted: app.shown?.painted ?? false,
    empty: app.shown?.status.kind === "empty",
    live: app.shown?.live ?? null,
    watching: openFeed(app) !== undefined,
    asked: app.held.length,
    onCanvas: app.painters.filter((p) => !p.closed).flatMap((p) => p.pushed.map((b) => b[0] ?? 0)),
  }),
  async close() {
    await reactAct(async () => cleanup());
    standInBridge(null);
  },
});

interface State {
  s: Session;
  refresh: number;
  live: boolean | null;
  painted: boolean;
  empty: boolean;
  /** Still requests out, in order; only the newest one's reply counts. */
  out: Array<number>;
  epoch: number;
}

/** The view asks for a still whenever it has no live capture and its target or refresh changes. */
const ask = (st: State) => {
  st.epoch += 1;
  st.out.push(st.epoch);
};

export default test<Act, State, { preview: typeof previewHost }>({
  id: "computer-use-preview",
  maxSteps: 14,
  hosts: { preview: previewHost },
  state: () => ({
    s: "a",
    refresh: 0,
    live: null,
    painted: false,
    empty: false,
    out: [],
    epoch: 0,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [];

    if (w.state.live !== false) {
      out.push(choice<Act>({ op: "frame" }, 3));
      out.push(choice<Act>({ op: "noLive" }));
    }

    for (const s of SESSIONS) out.push(choice<Act>({ op: "show", s, refresh: w.state.refresh }));
    out.push(choice<Act>({ op: "show", s: w.state.s, refresh: w.state.refresh + 1 }));

    w.state.out.forEach((_, index) => {
      for (const reply of ["image", "none", "throw"] as const)
        out.push(choice<Act>({ op: "still", index, reply }));
    });

    return out;
  },
  act(w, a) {
    const st = w.state;

    if (a.op === "frame") {
      st.live = true;
      st.painted = true;
      st.empty = false;
    } else if (a.op === "noLive") {
      st.live = false;
      ask(st);
    } else if (a.op === "show") {
      const moved = a.s !== st.s;

      if (moved) {
        Object.assign(st, { s: a.s, live: null, painted: false, empty: false });
        st.epoch += 1;
      } else if (a.refresh !== st.refresh && st.live === false) ask(st);

      st.refresh = a.refresh;
    } else {
      const [epoch] = st.out.splice(a.index, 1);

      if (epoch === st.epoch) {
        if (a.reply === "image") Object.assign(st, { painted: true, empty: false });
        else if (!st.painted) st.empty = true;
      }
    }

    w.hosts.preview.send(a);
  },
  check(w) {
    const seen = w.snapshots.preview;
    const st = w.state;

    expect(seen.asked, "a-still-is-asked-exactly-when-live-capture-is-gone").toEqual(st.out.length);
    expect(seen.watching, "frames-are-watched-until-the-host-says-there-are-none").toEqual(
      st.live !== false
    );
    expect(seen.live, "live-capture-is-this-targets-own").toEqual(st.live);
    expect(seen.painted, "painted-only-by-this-targets-own-frame").toEqual(st.painted);
    expect(seen.empty, "no-frame-only-when-nothing-was-painted").toEqual(st.empty);
    expect(
      seen.onCanvas.every((tag) => tag === TAG[st.s]),
      "the-canvas-holds-only-this-targets-frames"
    ).toEqual(true);
  },
});
