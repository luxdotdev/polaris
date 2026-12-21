/** The rail's rows at a given panel width, on a worst-case or a Loop record. */
import "../../../styles.css";
import { TooltipProvider } from "@polaris/ui";
import { createRoot } from "react-dom/client";
import { buildRail, LANE_MAX, laneWidth, NO_FACTS, plainFacts, railStep } from "../model/index.ts";
import { c1Record } from "../preview/graph.ts";
import { loopRunningRecord } from "../preview/loops.ts";
import { worstRecords } from "../preview/worst.ts";
import { laneStyle } from "./lane.tsx";
import { LoopWell } from "./loop.tsx";
import { type RowHandlers, RowView } from "./rows.tsx";

const query = new URLSearchParams(location.search);

document.documentElement.dataset["theme"] = query.get("theme") ?? "dark";

const RECORDS = {
  "fan-in": worstRecords["worst-fan-in"],
  "worst-80": worstRecords["worst-80"],
  loops: loopRunningRecord,
  proposal: () => c1Record(),
};

const noop = () => undefined;

const HANDLERS: RowHandlers = {
  onToggleGroup: noop,
  onFocus: noop,
  onReview: noop,
  onApprove: noop,
  onRetrySetup: noop,
  onStartWorker: noop,
  onProposal: noop,
  onHandover: noop,
  onRound: noop,
  onLoop: noop,
  endConfirm: null,
  onConfirmEnd: noop,
  menu: () => null,
};

const scene = Object.entries(RECORDS).find(([name]) => name === query.get("scene"));

const rail = buildRail((scene?.[1] ?? RECORDS["fan-in"])(), plainFacts({ worker: () => NO_FACTS }));

const step = railStep(rail.depth);

createRoot(document.getElementById("root")!).render(
  <TooltipProvider>
    <div className="bg-bg @container" style={{ width: Number(query.get("width") ?? "600") }}>
      <div className="px-1" style={laneStyle(laneWidth(rail.ids, LANE_MAX.tab))}>
        {rail.rows.map((row) => {
          const well = rail.wells.get(row.key);

          return (
            <div key={row.key} className="relative isolate" data-row={row.key}>
              {well === undefined ? null : <LoopWell part={well} step={step} />}
              <RowView row={row} on={HANDLERS} large={rail.large} step={step} />
            </div>
          );
        })}
      </div>
    </div>
  </TooltipProvider>
);
