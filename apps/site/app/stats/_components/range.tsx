"use client";

import { createContext, type ReactNode, useContext, useState } from "react";
import { exportFileName } from "../../../lib/stats/export";
import { RANGES, type Range } from "../../../lib/stats/types";
import { Segmented } from "./segmented";

const RangeContext = createContext<{ range: Range; setRange: (range: Range) => void }>({
  range: 30,
  setRange: () => {},
});

/** The range every /stats view shares; it survives moving between views. */
export function RangeProvider({ children }: { readonly children: ReactNode }) {
  const [range, setRange] = useState<Range>(30);

  return <RangeContext value={{ range, setRange }}>{children}</RangeContext>;
}

export const useRange = (): Range => useContext(RangeContext).range;

const link = "text-site-muted hover:text-text-strong text-[13px] leading-4 transition-colors";

/** 7, 30 or 90 days, and that range's downloads. */
export function RangeControl() {
  const { range, setRange } = useContext(RangeContext);

  return (
    <div className="flex items-center gap-5">
      <Segmented
        label="Range"
        value={range}
        options={RANGES.map((value) => ({ value, label: `${value} days` }))}
        onChange={setRange}
        size="md"
      />
      <div className="flex gap-4">
        <a href={`/stats/data/${exportFileName(range, "json")}`} download className={link}>
          JSON
        </a>
        <a href={`/stats/data/${exportFileName(range, "csv")}`} download className={link}>
          CSV
        </a>
      </div>
    </div>
  );
}

/** The footer's downloads, for the range in view. */
export function DownloadLinks() {
  const range = useRange();

  return (
    <>
      <a href={`/stats/data/${exportFileName(range, "json")}`} download className={link}>
        Download JSON
      </a>
      <a href={`/stats/data/${exportFileName(range, "csv")}`} download className={link}>
        Download CSV
      </a>
    </>
  );
}
