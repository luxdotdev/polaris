import "../../../../test/dom.testing.ts";
import { SessionId } from "@polaris/protocol";
import { act, cleanup, render } from "@testing-library/react";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { afterEach, expect, test } from "bun:test";
import type { EventFromLogic } from "xstate";
import { useEffect } from "react";
import { PreviewFeedItem } from "../../../../../shared/computerUseContract.ts";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { previewMachine } from "./preview.ts";
import { kickerOf, PictureView, pictureOf } from "./previewView.ts";
import {
  type PainterFactory,
  type PreviewStatus,
  type SessionPreview,
  useSessionPreview,
} from "./usePreview.ts";
import { drained } from "../../drain.testing.ts";

const A = SessionId.make("session-a");

const B = SessionId.make("session-b");

const image = (capturedAt: string, bytes = new Uint8Array([1, 2, 3])) => ({
  bytes,
  width: 1,
  height: 1,
  window: null,
  capturedAt,
});

let shown: SessionPreview | null = null;

const report = (preview: SessionPreview) => {
  shown = preview;
};

/** Painters made onto the canvas, in order: what each was given and whether it was closed. */
let painters: Array<{ readonly pushed: Array<Uint8Array>; closed: boolean }> = [];

const fakePainter: PainterFactory = () => {
  const made = { pushed: new Array<Uint8Array>(), closed: false };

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

/** What any painter still open will put on the canvas. */
const onCanvas = () => painters.filter((p) => !p.closed).flatMap((p) => p.pushed);

const Canvas = ({ paint }: { readonly paint: SessionPreview["canvas"] }) => <canvas ref={paint} />;

const Probe = ({
  sessionId,
  refresh,
  canvas = false,
}: {
  readonly sessionId: SessionId;
  readonly refresh: string;
  readonly canvas?: boolean;
}) => {
  const preview = useSessionPreview(
    { hostKey: "local", sessionId, maxEdgePx: 720, refresh },
    true,
    fakePainter
  );

  useEffect(() => {
    report(preview);
  });

  return canvas ? <Canvas paint={preview.canvas} /> : null;
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  shown = null;
  painters = [];
});

const A_BYTES = new Uint8Array([0xa]);

const frameOf = (bytes: Uint8Array<ArrayBuffer>) =>
  PreviewFeedItem.Frame({ image: image("2026-12-11T10:00:00.000Z", bytes) });

test("another session in the same view never paints the last one's frame", async () => {
  const bridge = installFakeBridge();
  const view = render(<Probe sessionId={A} refresh="1" canvas />);

  await act(async () => {
    bridge.feeds("computerUse.preview.watch")[0]?.listener.items([frameOf(A_BYTES)]);
  });
  expect(onCanvas()).toEqual([A_BYTES]);

  await act(async () => {
    view.rerender(<Probe sessionId={B} refresh="1" canvas />);
  });

  expect(onCanvas()).toEqual([]);
});

test.each([
  ["painted once it mounts", A, [A_BYTES]],
  ["dropped when the session changes", B, []],
])("a frame that came before the canvas mounted is %s", async (_, next, painted) => {
  const bridge = installFakeBridge();
  const view = render(<Probe sessionId={A} refresh="1" />);

  await act(async () => {
    bridge.feeds("computerUse.preview.watch")[0]?.listener.items([frameOf(A_BYTES)]);
  });

  await act(async () => {
    view.rerender(<Probe sessionId={next} refresh="1" canvas />);
  });

  expect(onCanvas()).toEqual(painted);
});

test("a still request that throws ends in no frame rather than waiting for good", async () => {
  const bridge = installFakeBridge();

  bridge.answer("computerUse.preview.latest", () => Promise.reject(new Error("bridge gone")));
  render(<Probe sessionId={A} refresh="1" />);

  await act(async () => {
    bridge.feeds("computerUse.preview.watch")[0]?.listener.items([PreviewFeedItem.NoLive()]);
  });
  await act(async () => drained());

  expect(shown?.status.kind).toBe("empty");
});

test("traced: on a Host without live capture, a refresh that finds nothing never shows the old frame over 'No frame yet'", async () => {
  const bridge = installFakeBridge();
  let latest: ReturnType<typeof image> | null = image("2026-12-11T10:00:00.000Z");

  bridge.answer("computerUse.preview.latest", () => ({ ok: true, value: latest }));
  const view = render(<Probe sessionId={A} refresh="1" />);

  await act(async () => {
    bridge.feeds("computerUse.preview.watch")[0]?.listener.items([PreviewFeedItem.NoLive()]);
  });
  expect(shown?.painted).toBe(true);

  latest = null;
  await act(async () => {
    view.rerender(<Probe sessionId={A} refresh="2" />);
  });

  expect(bridge.sent("computerUse.preview.latest")).toHaveLength(2);
  expect([shown?.painted, shown?.status.kind]).toEqual([true, "frames"]);
});

test("another session in the same view starts from waiting, with nothing of the last one's painted", async () => {
  const bridge = installFakeBridge();
  const view = render(<Probe sessionId={A} refresh="1" />);

  await act(async () => {
    bridge
      .feeds("computerUse.preview.watch")[0]
      ?.listener.items([PreviewFeedItem.Frame({ image: image("2026-12-11T10:00:00.000Z") })]);
  });
  expect([shown?.painted, shown?.status.kind, shown?.live]).toEqual([true, "frames", true]);

  await act(async () => {
    view.rerender(<Probe sessionId={B} refresh="1" />);
  });

  expect([shown?.painted, shown?.status.kind, shown?.live]).toEqual([false, "waiting", null]);
  expect(shown?.capturedAt).toBeNull();
});

type PreviewEvent = EventFromLogic<typeof previewMachine>;

const EVENTS: ReadonlyArray<PreviewEvent> = [
  { type: "watched", frame: { window: null }, idle: null },
  { type: "watched", frame: null, idle: "screen-locked" },
  { type: "watched", frame: null, idle: null },
  { type: "noLive" },
  { type: "still", window: null, capturedAt: "2026-12-11T10:00:00.000Z" },
  { type: "stillNone" },
];

const walk = walkMachine(previewMachine, { events: EVENTS });

test("'no frame' is reached only before any frame painted, and a painted frame is never dropped", () => {
  for (const s of walk.states) if (s.matches("empty")) expect(s.context.painted).toBe(false);

  for (const { state, event, nextState } of walk.edges) {
    if (state.context.painted) expect(nextState.context.painted).toBe(true);

    // A still request that finds nothing is 'no frame' exactly when nothing was painted.
    if (event.type === "stillNone")
      expect(nextState.matches("empty")).toBe(!state.context.painted || state.matches("empty"));
  }
});

const LIVE_STATES = [
  { kind: "live" },
  { kind: "last-frame" },
  { kind: "locked", message: null },
  { kind: "in-use", holder: B },
] as const;

const STATUSES: ReadonlyArray<PreviewStatus> = [
  { kind: "waiting" },
  { kind: "frames", window: null, capturedAt: null },
  { kind: "idle", reason: "screen-locked" },
  { kind: "empty" },
];

test("the picture shows exactly when a frame is painted, and the kicker says LIVE only over one", () => {
  forEveryCombination({ state: LIVE_STATES, status: STATUSES, painted: [false, true] }, (input) => {
    const picture = pictureOf({ ...input, host: "Build box" });
    const inUse = input.state.kind === "in-use";
    const locked = input.state.kind === "locked";
    const frame = input.painted && !inUse;
    const kicker = kickerOf(input.state, picture, null);

    expect(PictureView.$is("Frame")(picture)).toBe(frame);
    expect(PictureView.$is("InUse")(picture)).toBe(inUse);
    expect(PictureView.$is("Waiting")(picture)).toBe(
      !inUse && !input.painted && input.status.kind === "waiting" && !locked
    );
    // "No frame yet" is never written under a painted frame.
    expect(PictureView.$is("NoFrame")(picture) && input.painted).toBe(false);

    expect(kicker.live).toBe(frame && input.state.kind === "live");
    expect(kicker.text === "WAITING").toBe(PictureView.$is("Waiting")(picture));
    expect(kicker.text === "NO FRAME").toBe(PictureView.$is("NoFrame")(picture));
    expect(kicker.text === "LIVE").toBe(kicker.live);
  });
});

test("traced: a live run whose Host has no window yet doesn't claim LIVE", () => {
  const picture = pictureOf({
    state: { kind: "live" },
    status: { kind: "idle", reason: "no-window" },
    painted: false,
    host: "Build box",
  });

  expect([picture, kickerOf({ kind: "live" }, picture, null)]).toEqual([
    PictureView.NoFrame({ note: "No window yet", locked: false }),
    { live: false, text: "NO FRAME" },
  ]);
});
