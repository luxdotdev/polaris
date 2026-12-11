import { expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import type { SimulatorStatus } from "../connection.ts";
import { type Attach, type Hub, LiveView, liveViewOf, Overlay, statusFor } from "./liveView.ts";

const EPOCH = 1;

const current: Hub = { epoch: EPOCH, port: 41_001, token: "token-b" };

const stale: Hub = { epoch: 0, port: 41_000, token: "token-a" };

const attaches: ReadonlyArray<Attach> = [
  { kind: "starting" },
  { kind: "attached", ...current },
  { kind: "attached", ...stale },
  { kind: "failed", detail: "The hub didn't start." },
];

const status = (
  phase: SimulatorStatus["phase"],
  painted: boolean,
  detail: string | null = null,
  stalled = false
): SimulatorStatus => ({
  phase,
  stalled,
  screen: painted ? { width: 1080, height: 2424 } : null,
  format: "annexb",
  orientation: null,
  detail,
});

const statuses: ReadonlyArray<SimulatorStatus | null> = [
  null,
  status("connecting", false),
  status("live", true),
  status("live", false),
  status("live", true, null, true),
  status("reconnecting", true, "The hub went away."),
  status("reconnecting", false, "The hub went away."),
  status("failed", false, "The hub went away."),
  status("failed", true, null),
];

const tagOf = (view: LiveView) => view._tag;

test("an attach failure wins, its detail over the stream's", () => {
  forEveryCombination({ status: statuses, restarting: [false, true] }, (input) => {
    const view = liveViewOf({ ...input, attach: attaches[3]!, epoch: EPOCH });

    expect(view).toEqual(LiveView.Failed({ detail: "The hub didn't start." }));
  });
});

test("no hub yet is Starting, whatever the stream said", () => {
  forEveryCombination({ status: statuses, restarting: [false, true] }, (input) => {
    expect(tagOf(liveViewOf({ ...input, attach: attaches[0]!, epoch: EPOCH }))).toBe("Starting");
  });
});

test("a stream that failed on this epoch's hub is Failed with its detail, unless a restart is under way", () => {
  forEveryCombination({ detail: [null, "The hub went away."], restarting: [false, true] }, (i) => {
    const view = liveViewOf({
      attach: attaches[1]!,
      epoch: EPOCH,
      status: status("failed", false, i.detail),
      restarting: i.restarting,
    });

    expect(view).toEqual(
      i.restarting ? LiveView.Starting() : LiveView.Failed({ detail: i.detail ?? "" })
    );
  });
});

test("a hub from before the restart is Starting unless a live stream is still mounted on it", () => {
  forEveryCombination({ status: statuses, restarting: [false, true] }, (input) => {
    const view = liveViewOf({ ...input, attach: attaches[2]!, epoch: EPOCH });
    const mounted = input.status !== null && input.status.phase !== "failed";

    expect(tagOf(view)).toBe(mounted ? "Streaming" : "Starting");

    if (LiveView.$is("Streaming")(view)) expect(view.hub).toEqual(stale);
  });
});

test("a streaming pane has one overlay: Connecting before a frame, then the strip while it comes back", () => {
  forEveryCombination(
    { attach: attaches.slice(1, 3), status: statuses, restarting: [false, true] },
    (input) => {
      const view = liveViewOf({ ...input, epoch: EPOCH });

      if (!LiveView.$is("Streaming")(view)) return;
      const painted = input.status?.screen != null;
      const comingBack = input.restarting || input.status?.phase === "reconnecting";
      const stalled = input.status?.stalled === true;

      expect(view.overlay._tag).toBe(
        !painted ? "Connecting" : comingBack ? "Reconnecting" : stalled ? "Stalled" : "None"
      );
    }
  );

  const live = liveViewOf({
    attach: attaches[1]!,
    epoch: EPOCH,
    status: status("live", true),
    restarting: false,
  });

  expect(live).toEqual(LiveView.Streaming({ hub: current, overlay: Overlay.None() }));
});

test("the input strip shows exactly when a painted stream is live, its input stalled, and no restart is under way (14-10)", () => {
  forEveryCombination(
    {
      attach: attaches,
      phase: ["connecting", "live", "reconnecting", "failed"] as const,
      painted: [false, true],
      stalled: [false, true],
      restarting: [false, true],
    },
    ({ attach, phase, painted, stalled, restarting }) => {
      const view = liveViewOf({
        attach,
        epoch: EPOCH,
        status: status(phase, painted, null, stalled),
        restarting,
      });

      const shown = LiveView.$is("Streaming")(view) && Overlay.$is("Stalled")(view.overlay);

      expect(shown).toBe(
        attach.kind === "attached" && phase === "live" && painted && stalled && !restarting
      );
    }
  );
});

test("a status belongs to the hub it was reported on: epoch, port and token", () => {
  const reports = [
    null,
    current,
    stale,
    { ...current, epoch: 0 },
    { ...current, port: 41_000 },
    { ...current, token: "token-a" },
  ];

  forEveryCombination({ hub: reports, attach: attaches }, ({ hub, attach }) => {
    const reported = hub === null ? null : { hub, status: status("failed", false) };

    const same =
      hub !== null &&
      attach.kind === "attached" &&
      [attach.epoch, attach.port, attach.token].join() === [hub.epoch, hub.port, hub.token].join();

    expect(statusFor(reported, attach) !== null).toBe(same);
  });
});
