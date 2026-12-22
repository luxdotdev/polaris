/**
 * The renderer's part of the Desktop App's own Telemetry Reports (ADR 0142, ENG-1384): it only
 * listens while main says Product telemetry collects here. Nothing runs per frame: long frames
 * come from Chromium's observers, and a batch goes to main at most once a minute when dirty.
 */
import type { StoreApi } from "zustand/vanilla";
import type { PolarisApi } from "../../shared/api.ts";
import type { NavState } from "../routes/selection.ts";
import { Overlay } from "../routes/stage.ts";
import { onSwitchTimed } from "../routes/switchTimer.ts";
import type { AppState } from "../store/store.ts";
import { createRecorder, milestonesIn, VIEW_FEATURES } from "./recorder.ts";

const BATCH_MS = 60_000;

const ALL_MILESTONES = 4;

type Api = Pick<PolarisApi, "request" | "onAppEvent">;

export interface ClientTelemetryInput {
  readonly api: Api;
  readonly app: StoreApi<AppState>;
  readonly nav: StoreApi<NavState>;
}

const observe = (type: string, seen: (entry: PerformanceEntry) => void) => {
  if (!PerformanceObserver.supportedEntryTypes.includes(type)) return () => {};

  const observer = new PerformanceObserver((list) => list.getEntries().forEach(seen));
  observer.observe({ type, buffered: false });

  return () => observer.disconnect();
};

/** Starts listening when main collects, stops when it doesn't; returns the uninstaller. */
export const installClientTelemetry = ({ api, app, nav }: ClientTelemetryInput) => {
  let stop: (() => void) | null = null;
  let checking = 0;

  const enable = () => {
    const recorder = createRecorder();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lookForMilestones = true;
    let known = 0;

    const flush = () => {
      timer = null;

      if (lookForMilestones) {
        const state = app.getState();
        const found = milestonesIn(state);
        recorder.milestones(found);
        recorder.hosts(state.hosts.length);
        known = found.length;
        lookForMilestones = false;
      }

      if (recorder.dirty()) void api.request("telemetry.client.record", recorder.take());
    };

    const soon = () => {
      timer ??= setTimeout(flush, BATCH_MS);
    };

    const touched =
      <A extends unknown[]>(record: (...args: A) => void) =>
      (...args: A) => {
        record(...args);
        soon();
      };

    const stops = [
      onSwitchTimed(touched(recorder.workspaceSwitch)),
      observe(
        "long-animation-frame",
        touched((entry) => recorder.longFrame(entry.duration))
      ),
      observe(
        "longtask",
        touched(() => recorder.longTask())
      ),
      nav.subscribe((next, prev) => {
        if (next.mode !== prev.mode) touched(recorder.feature)(VIEW_FEATURES[next.mode]);

        const palette = Overlay.$is("Palette");

        if (palette(next.overlay) && !palette(prev.overlay))
          touched(recorder.feature)("command-palette");
      }),
      app.subscribe((next, prev) => {
        if (known >= ALL_MILESTONES) return;

        if (next.hosts === prev.hosts && next.hostModels === prev.hostModels) return;
        lookForMilestones = true;
        soon();
      }),
    ];

    const leave = () => flush();
    window.addEventListener("pagehide", leave);
    soon();

    return () => {
      for (const unsubscribe of stops) unsubscribe();
      window.removeEventListener("pagehide", leave);

      if (timer !== null) clearTimeout(timer);
    };
  };

  const check = async () => {
    const ask = ++checking;
    const status = await api.request("telemetry.client.status", {});

    if (ask !== checking) return;
    const collects = status.ok && status.value.state !== "off";

    if (collects && stop === null) stop = enable();
    else if (!collects && stop !== null) {
      stop();
      stop = null;
    }
  };

  const unlisten = api.onAppEvent((event) => {
    if (event.kind === "product-telemetry") void check();
  });

  void check();

  return () => {
    // A status still on its way must not start listening after this.
    checking++;
    unlisten();
    stop?.();
    stop = null;
  };
};
