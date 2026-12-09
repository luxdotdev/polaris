"use client";

import { useState } from "react";
import { labHues } from "./colors";
import { Panel } from "./header";
import { useRange } from "./range";
import { Segmented } from "./segmented";
import { Legend, type Metric, ShareChart, shareModel } from "./share-chart";
import type { LabsViewData } from "./view-data";

const METRIC_OPTIONS = [
  { value: "outputTokens", label: "Output tokens" },
  { value: "turns", label: "Turns" },
  { value: "spendUsd", label: "Est. spend" },
] as const satisfies ReadonlyArray<{ value: Metric; label: string }>;

const MODE_OPTIONS = [
  { value: "stacked", label: "Stacked" },
  { value: "lines", label: "Lines" },
] as const;

const CAPTIONS: Readonly<Record<Metric, string>> = {
  outputTokens: "Share of each day's output tokens, by the lab that made the Model",
  turns: "Share of each day's Turns, by the lab that made the Model",
  spendUsd:
    "Share of each day's estimated spend at API list prices, by the lab that made the Model",
};

/** The Labs view (Paper T3b). */
export function LabsView({ data }: { readonly data: LabsViewData }) {
  const range = useRange();
  const [metric, setMetric] = useState<Metric>("outputTokens");
  const [mode, setMode] = useState<"stacked" | "lines">("stacked");
  const model = shareModel(data.labShare, data.days[`${range}`], metric, (lab) => lab, labHues);

  return (
    <Panel
      title="Lab share"
      caption={CAPTIONS[metric]}
      actions={
        <>
          <Segmented label="Measure" value={metric} options={METRIC_OPTIONS} onChange={setMetric} />
          <Segmented label="Chart" value={mode} options={MODE_OPTIONS} onChange={setMode} />
        </>
      }
    >
      <Legend series={model.series} />
      <ShareChart model={model} mode={mode} label="Lab share" />
    </Panel>
  );
}
