/**
 * The open Profile's body (DESIGN.md, Traces → Profile, "Profile layout and scrubber"; Paper P1,
 * P2): the range row, the minimap scrubber, then the flame chart beside hot functions. Every part
 * follows one window in the store, so the minimap and flame chart never disagree; hot functions and
 * the legend are recomputed for it.
 */
import type { Profile, ProfileDetail, ProfileFunction, TraceDetail } from "@polaris/protocol";
import { useDeferredValue, useMemo, useState } from "react";
import { useApp } from "../../../../shell/hooks.ts";
import type { FlameLayout, FlameWindow } from "../../model/profile/flame.ts";
import { opensInEditor } from "../../model/profile/labels.ts";
import { minimapBands } from "../../model/profile/minimap.ts";
import { openTraceNs } from "../../model/profile/openTrace.ts";
import { originsOf } from "../../model/profile/origin.ts";
import { overlap } from "../../model/profile/overlap.ts";
import { originTimes, rangeStats } from "../../model/profile/rangeStats.ts";
import { selectFrame, setFlameWindow, useProfileSelection } from "../../model/profile/store.ts";
import type { TracesSessionKey } from "../../model/session.ts";
import { FlameChart, flameHeight } from "./FlameChart.tsx";
import { FRAMES, type Palette } from "./flameDraw.ts";
import { FlameRuler } from "./FlameRuler.tsx";
import { type HotBy, HotFunctions } from "./HotFunctions.tsx";
import { Minimap } from "./Minimap.tsx";
import type { ProfilePlace } from "./placement.ts";
import { RangeRow } from "./RangeRow.tsx";

/** The minimap's track by density in the main area; docked it is 32px at every density. */
export const MINIMAP = { calm: 64, balanced: 56, compact: 40 } as const;

const DOCKED_MINIMAP = 32;

/** How long the recording is, in ms: whichever ends later, its frames or its duration. */
export const totalOf = (detail: ProfileDetail, layout: FlameLayout) =>
  Math.max(layout.endMs, detail.profile.durationMs, 0.001);

export const ProfileBody = ({
  at,
  detail,
  summary,
  layout,
  trace,
  checkout,
  place,
  palette,
  onOpen,
}: {
  readonly at: TracesSessionKey;
  readonly detail: ProfileDetail;
  /** The sidebar's copy of the Profile, which placement and the header read too. */
  readonly summary: Profile;
  readonly layout: FlameLayout;
  readonly trace: TraceDetail | null;
  readonly checkout: string | null;
  readonly place: ProfilePlace;
  readonly palette: Palette;
  readonly onOpen: (fn: ProfileFunction) => void;
}) => {
  const { frame, window } = useProfileSelection(at);
  const density = useApp((s) => s.density);
  const rowHeight = FRAMES[density];
  const [by, setBy] = useState<HotBy>("self");
  const total = totalOf(detail, layout);
  const whole = useMemo(() => ({ from: 0, to: total }), [total]);

  const mark = useMemo(() => {
    if (trace === null) return null;
    const { startNs, endNs } = openTraceNs(trace);

    return overlap(summary, startNs, endNs)?.profile ?? null;
  }, [trace, summary]);

  const { hostKey, sessionId } = at;
  const key = useMemo(() => ({ hostKey, sessionId }), [hostKey, sessionId]);
  // A Profile opens on the stretch it shares with the open trace; a reset shows all of it.
  const shown = window ?? mark ?? whole;
  // Hot functions and the legend follow a beat behind a fast scrub; the chart never does.
  const settled = useDeferredValue(shown);
  const origins = originsOf(detail.hotFunctions, checkout);
  const bands = useMemo(() => minimapBands(layout, origins, total), [layout, origins, total]);
  const stats = useMemo(() => rangeStats(detail, layout, settled), [detail, layout, settled]);

  const legend = useMemo(
    () => ({
      window: stats.window,
      durationMs: stats.durationMs,
      times: originTimes(stats, origins),
    }),
    [stats, origins]
  );

  const docked = place === "docked";
  const onWindow = (next: FlameWindow | null) => setFlameWindow(key, next ?? whole);

  return (
    <div className={docked ? "flex flex-col" : "flex min-h-0 flex-1 flex-col"}>
      <RangeRow
        window={shown}
        total={total}
        legend={legend}
        palette={palette}
        mark={docked ? mark : null}
        docked={docked}
        onShowAll={() => onWindow(whole)}
      />
      <Minimap
        bands={bands}
        palette={palette}
        window={shown}
        total={total}
        height={docked ? DOCKED_MINIMAP : MINIMAP[density]}
        handle={docked ? 8 : 10}
        mark={docked ? mark : null}
        onWindow={onWindow}
      />
      <div className={`px-panel pb-panel flex gap-6 pt-3 ${docked ? "" : "min-h-0 flex-1"}`}>
        <div className={docked ? "flex min-w-0 flex-1" : "flex min-h-0 min-w-0 flex-1 flex-col"}>
          {/* Paper P1 rules the main area's chart; docked (P2), the minimap's axis is enough. */}
          {docked ? null : <FlameRuler window={shown} total={total} />}
          <FlameChart
            detail={detail}
            layout={layout}
            window={shown}
            total={total}
            frame={frame}
            mark={mark}
            checkout={checkout}
            palette={palette}
            rowHeight={rowHeight}
            fill={!docked}
            onFrame={(node) => selectFrame(key, node)}
            onOpen={(node) => {
              const fn = detail.hotFunctions[layout.functionOf[node] ?? -1];

              if (fn !== undefined && opensInEditor(fn, checkout)) onOpen(fn);
            }}
            onWindow={onWindow}
          />
        </div>
        <HotFunctions
          detail={detail}
          stats={stats}
          origins={origins}
          palette={palette}
          by={by}
          onBy={setBy}
          checkout={checkout}
          onOpen={onOpen}
          height={docked ? flameHeight(rowHeight) : null}
        />
      </div>
    </div>
  );
};
