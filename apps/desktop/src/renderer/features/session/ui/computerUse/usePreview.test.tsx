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
import { type PreviewStatus, type SessionPreview, useSessionPreview } from "./usePreview.ts";

const A = SessionId.make("session-a");

const B = SessionId.make("session-b");

const image = (capturedAt: string) => ({
  bytes: new Uint8Array([1, 2, 3]),
  width: 1,
  height: 1,
  window: null,
  capturedAt,
});

let shown: SessionPreview | null = null;

const report = (preview: SessionPreview) => {
  shown = preview;
};

const Probe = ({
  sessionId,
  refresh,
}: {
  readonly sessionId: SessionId;
  readonly refresh: string;
}) => {
  const preview = useSessionPreview({ hostKey: "local", sessionId, maxEdgePx: 720, refresh }, true);

  useEffect(() => {
    report(preview);
  });

  return null;
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  shown = null;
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

  expect([shown?.painted, shown?.status.kind]).not.toEqual([true, "empty"]);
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

  for (const { state, nextState } of walk.edges)
    if (state.context.painted) expect(nextState.context.painted).toBe(true);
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

    expect(PictureView.$is("Frame")(picture)).toBe(input.painted && !inUse);
    // "No frame yet" is never written under a painted frame.
    expect(PictureView.$is("NoFrame")(picture) && input.painted).toBe(false);

    if (kickerOf(input.state, picture, null).live)
      expect(PictureView.$is("Waiting")(picture)).toBe(false);

    expect(PictureView.$is("Waiting")(picture)).toBe(
      !inUse && !input.painted && input.status.kind === "waiting" && input.state.kind !== "locked"
    );
  });
});
