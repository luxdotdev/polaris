/** Small pieces the view shares: the mono kicker and a probe's age. */
import type { ReactNode } from "react";
import { useState } from "react";
import { age } from "../../../shell/copy.ts";

export const KICKER =
  "text-text-subtle font-mono text-[11px] leading-[14px] tracking-[0.06em] uppercase";

export const Kicker = ({
  children,
  trailing,
}: {
  readonly children: ReactNode;
  readonly trailing?: ReactNode;
}) => (
  <div className="flex items-baseline gap-2">
    <h3 className={`${KICKER} min-w-0 flex-1 truncate`}>{children}</h3>
    {trailing}
  </div>
);

/** "now", "4m", "2h", from epoch milliseconds. */
export const ageOf = (at: number, now: number) => age(new Date(at).toISOString(), now);

/** The time the view first rendered, so ages hold still while it's open. */
export const useNow = () => useState(() => Date.now())[0];

export const LINK =
  "text-caption text-text-default hover:text-text-strong focus-visible:ring-starlight rounded-control inline-flex shrink-0 cursor-default items-center gap-1.5 outline-none focus-visible:ring-2 disabled:opacity-(--opacity-dimmed)";
