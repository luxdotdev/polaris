"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import { exportFileName } from "../../../lib/stats/export";
import { RANGES, type Range } from "../../../lib/stats/types";
import { Segmented } from "./segmented";

interface StatsPlace {
  readonly range: Range;
  readonly setRange: (range: Range) => void;
  /** Where the views are mounted, e.g. `/stats`. */
  readonly base: string;
  /** Whether `${base}/data/…` serves downloads. */
  readonly exports: boolean;
}

const RangeContext = createContext<StatsPlace>({
  range: 30,
  setRange: () => {},
  base: "/stats",
  exports: true,
});

/** The range every view shares (it survives moving between views), and where the views live. */
export function RangeProvider({
  base,
  exports,
  children,
}: {
  readonly base: string;
  readonly exports: boolean;
  readonly children: ReactNode;
}) {
  const [range, setRange] = useState<Range>(30);

  return <RangeContext value={{ range, setRange, base, exports }}>{children}</RangeContext>;
}

export const useRange = (): Range => useContext(RangeContext).range;

export const useStatsBase = (): string => useContext(RangeContext).base;

const useDownload = () => {
  const { range, base, exports } = useContext(RangeContext);

  return exports
    ? (format: "json" | "csv") => `${base}/data/${exportFileName(range, format)}`
    : null;
};

const link = "text-site-muted hover:text-text-strong text-[13px] leading-4 transition-colors";

/** 7, 30 or 90 days, and that range's downloads. */
export function RangeControl() {
  const { range, setRange } = useContext(RangeContext);
  const download = useDownload();

  return (
    <div className="flex items-center gap-5">
      <Segmented
        label="Range"
        value={range}
        options={RANGES.map((value) => ({ value, label: `${value} days` }))}
        onChange={setRange}
        size="md"
      />
      {download ? (
        <div className="flex gap-4">
          <a href={download("json")} download className={link}>
            JSON
          </a>
          <a href={download("csv")} download className={link}>
            CSV
          </a>
        </div>
      ) : null}
    </div>
  );
}

/** The footer's downloads, for the range in view. */
export function DownloadLinks() {
  const download = useDownload();

  if (download === null) return null;

  return (
    <>
      <a href={download("json")} download className={link}>
        Download JSON
      </a>
      <a href={download("csv")} download className={link}>
        Download CSV
      </a>
    </>
  );
}
