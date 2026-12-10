"use client";

import { useState } from "react";
import { compact, percent, seconds, whole } from "../../../lib/stats/format";
import type { Headline, MixBucket, Scope } from "../../../lib/stats/types";
import { assignColours, GREY, harnessHues, labHues, OTHER, OTHER_COLOUR } from "./colors";
import { Panel } from "./header";
import { Figure, type ListItem, MixCard, ShareBars } from "./lists";
import { useRange } from "./range";
import { Segmented } from "./segmented";
import { Legend, type Metric, ShareChart, shareModel } from "./share-chart";
import { SpeedTable } from "./speed-table";
import type { ModelsViewData } from "./view-data";

const SCOPE_OPTIONS = [
  { value: "all", label: "All" },
  { value: "interactive", label: "Interactive" },
  { value: "constellations", label: "Constellations" },
] as const satisfies ReadonlyArray<{ value: Scope; label: string }>;

const METRIC_OPTIONS = [
  { value: "outputTokens", label: "Output tokens" },
  { value: "turns", label: "Turns" },
] as const satisfies ReadonlyArray<{ value: Metric; label: string }>;

const OS_NAMES = new Map([
  ["darwin", "macOS"],
  ["linux", "Linux"],
  ["windows", "Windows"],
]);

const CLASS_NAMES = new Map([
  ["low", "Low · 4 cores or 4 GB and under"],
  ["mid", "Mid"],
  ["high", "High · 12+ cores and 32+ GB"],
]);

const CLASS_ORDER = ["low", "mid", "high", OTHER];

const was = (value: number, format: (n: number) => string, range: number) =>
  value === 0 ? `none the ${range} days before` : `was ${format(value)} the ${range} days before`;

function Figures({ headline, range }: { readonly headline: Headline; readonly range: number }) {
  const { previous } = headline;

  return (
    <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 lg:gap-5">
      <Figure
        label="Output tokens"
        value={compact(headline.outputTokens)}
        note={was(previous.outputTokens, compact, range)}
      />
      <Figure
        label="Turns"
        value={compact(headline.turns)}
        note={`${percent(headline.constellationTurnShare)} from constellation workers`}
      />
      <Figure
        label="Active hosts"
        value={whole(headline.activeHosts)}
        note="sent at least one report"
      />
      <Figure
        label="Median speed"
        value={
          headline.medianTokensPerSec === null
            ? "—"
            : `${Math.round(headline.medianTokensPerSec)} tok/s`
        }
        note={
          headline.medianTtftMs === null
            ? "no first-token timings"
            : `first token in ${seconds(headline.medianTtftMs)}`
        }
      />
    </dl>
  );
}

const mixItems = (
  buckets: ReadonlyArray<MixBucket>,
  nameOf: (bucket: string) => string,
  colourOf: (bucket: string, index: number) => string
): ReadonlyArray<ListItem> =>
  buckets.map((bucket, index) => ({
    key: bucket.bucket,
    name: nameOf(bucket.bucket),
    share: bucket.share,
    colour: bucket.bucket === OTHER ? OTHER_COLOUR : colourOf(bucket.bucket, index),
  }));

const OS_HUES = ["#BCD3FF", "#7FA2F5", GREY];

const CLASS_HUES = new Map([
  ["low", GREY],
  ["mid", "#7FA2F5"],
  ["high", "#BCD3FF"],
]);

/** The Models view (Paper T3). */
export function ModelsView({ data }: { readonly data: ModelsViewData }) {
  const range = useRange();
  const [metric, setMetric] = useState<Metric>("outputTokens");
  const [scope, setScope] = useState<Scope>("all");
  const stats = data.ranges[`${range}`];
  const days = data.days[`${range}`];
  const modelName = (key: string) => data.names.models[key] ?? key;
  const hues = (key: string) => labHues(data.names.labs[key] ?? "");
  const model = shareModel(data.modelShare[scope], days, metric, modelName, hues);

  const colours = assignColours(
    stats.speed.map((row) => row.group),
    hues
  );

  const colourOf = (key: string) =>
    model.series.find((s) => s.group === key)?.colour ?? colours.get(key) ?? GREY;

  const arrivals = stats.arrivals[scope]
    .filter((arrival) => model.series.some((s) => s.group === arrival.group))
    .slice(0, 2)
    .map((arrival) => ({ ...arrival, label: `${modelName(arrival.group)} arrives` }));

  const shares = (list: ReadonlyArray<{ group: string; share: number }>): ReadonlyArray<ListItem> =>
    list.slice(0, 6).map((row) => ({
      key: row.group,
      name: modelName(row.group),
      share: row.share,
      colour: row.group === OTHER ? OTHER_COLOUR : colourOf(row.group),
    }));

  const harnessColours = assignColours(
    stats.mix.harness.map((row) => row.bucket),
    harnessHues
  );

  const classes = [...stats.mix.performanceClass].sort(
    (a, b) => CLASS_ORDER.indexOf(a.bucket) - CLASS_ORDER.indexOf(b.bucket)
  );

  return (
    <div className="flex flex-col gap-5">
      <Figures headline={stats.headline} range={range} />
      <Panel
        title="Model share"
        caption={`Share of each day's ${metric === "turns" ? "Turns" : "output tokens"}, by Model`}
        actions={
          <>
            <Segmented
              label="Measure"
              value={metric}
              options={METRIC_OPTIONS}
              onChange={setMetric}
            />
            <Segmented
              label="Agent sessions"
              value={scope}
              options={SCOPE_OPTIONS}
              onChange={setScope}
            />
          </>
        }
      >
        <Legend series={model.series} />
        <ShareChart model={model} arrivals={arrivals} label="Model share" />
      </Panel>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Panel title="Reach" caption="Share of active hosts that ran the Model on an average day">
          <ShareBars items={shares(stats.reach)} />
        </Panel>
        <Panel
          title="Preference"
          caption="Share of active hosts whose most-used Model it is, by output tokens"
        >
          <ShareBars items={shares(stats.preference)} />
        </Panel>
      </div>
      <Panel
        title="Speed and spend by Model"
        caption="Medians across Turns. Spend is what the same tokens would cost at API list prices."
      >
        <SpeedTable
          rows={stats.speed}
          modelName={modelName}
          harnessName={(kind) => data.names.harnesses[kind] ?? OTHER}
          colourOf={colourOf}
        />
      </Panel>
      <div className="flex flex-col gap-5 lg:flex-row">
        <MixCard
          title="Harness"
          items={mixItems(
            stats.mix.harness,
            (kind) => data.names.harnesses[kind] ?? OTHER,
            (kind) => harnessColours.get(kind) ?? GREY
          )}
        />
        <MixCard
          title="Host OS"
          items={mixItems(
            stats.mix.os,
            (os) => OS_NAMES.get(os) ?? os,
            (_, index) => OS_HUES[index] ?? GREY
          )}
        />
        <MixCard
          title="Performance class"
          items={mixItems(
            classes,
            (bucket) => CLASS_NAMES.get(bucket) ?? bucket,
            (bucket) => CLASS_HUES.get(bucket) ?? GREY
          )}
        />
      </div>
    </div>
  );
}
