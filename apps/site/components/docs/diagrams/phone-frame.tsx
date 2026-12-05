"use client";

/**
 * An iPhone drawn in tokens, for the Mobile App's figures: the bezel, the Dynamic Island, the
 * status bar and the home indicator. Screens inside it copy `apps/mobile/src`'s layouts.
 */
import { cn } from "@polaris/ui";
import type { ReactNode } from "react";

const BEZEL =
  "bg-[color-mix(in_oklab,var(--color-text-strong)_16%,var(--color-ground))] shadow-[0_0_0_1px_var(--color-hairline),0_24px_60px_color-mix(in_oklab,black_35%,transparent)]";

function Signal() {
  return (
    <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden="true" className="fill-current">
      <rect x="0" y="7" width="3" height="3" rx="0.6" />
      <rect x="4.3" y="5" width="3" height="5" rx="0.6" />
      <rect x="8.6" y="2.6" width="3" height="7.4" rx="0.6" />
      <rect x="12.9" y="0" width="3" height="10" rx="0.6" />
    </svg>
  );
}

function Battery() {
  return (
    <svg width="24" height="11" viewBox="0 0 24 11" aria-hidden="true">
      <rect
        x="0.5"
        y="0.5"
        width="20"
        height="10"
        rx="3"
        className="fill-none stroke-current opacity-40"
      />
      <rect x="2" y="2" width="14" height="7" rx="1.6" className="fill-current" />
      <rect x="21.5" y="3.5" width="1.6" height="4" rx="0.8" className="fill-current opacity-40" />
    </svg>
  );
}

/** The status bar: the time, then signal and battery beside the island. */
function StatusBar({ time, hideTime }: { readonly time: string; readonly hideTime: boolean }) {
  return (
    <div className="text-text-strong relative z-20 flex h-[46px] shrink-0 items-center justify-between px-7 pt-1">
      <span className="w-12 text-[14px] font-semibold tabular-nums">{hideTime ? "" : time}</span>
      <span className="flex items-center gap-1.5">
        <Signal />
        <Battery />
      </span>
    </div>
  );
}

/** The Dynamic Island: system black in both themes; `children` widen it (the compact activity). */
function Island({ children }: { readonly children?: ReactNode }) {
  return (
    <div
      className={cn(
        "absolute top-[10px] left-1/2 z-30 -translate-x-1/2 bg-[#000] text-[#fff] shadow-[0_0_0_1px_rgb(255_255_255/0.07)] transition-[width,height,border-radius] duration-300 ease-out",
        children === undefined
          ? "h-[28px] w-[92px] rounded-full"
          : "h-[28px] w-[176px] rounded-full"
      )}
    >
      {children}
    </div>
  );
}

export interface PhoneFrameProps {
  /** What the figure shows, for screen readers. */
  readonly label: string;
  readonly children: ReactNode;
  readonly time?: string;
  /** The lock screen draws its own large time, so the status bar leaves it out. */
  readonly lockScreen?: boolean;
  /** The compact Live Activity's content in the island; none draws the resting pill. */
  readonly island?: ReactNode;
  /** The screen's height in px; the width is fixed. */
  readonly height?: number;
  /** Draws the whole phone smaller (CSS zoom), for a row of phones. */
  readonly zoom?: number;
  readonly className?: string;
}

/** An iPhone, 288px wide, with `children` as its screen below the status bar. */
export function PhoneFrame({
  label,
  children,
  time = "9:41",
  lockScreen = false,
  island,
  height = 590,
  zoom,
  className,
}: PhoneFrameProps) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn("w-[288px] shrink-0 rounded-[46px] p-[7px]", BEZEL, className)}
      style={zoom === undefined ? undefined : { zoom }}
    >
      <div
        className="bg-ground relative isolate flex flex-col overflow-hidden rounded-[39px]"
        style={{ height }}
      >
        <Island>{island}</Island>
        <StatusBar time={time} hideTime={lockScreen} />
        <div className="relative flex min-h-0 flex-1 flex-col">{children}</div>
        <div className="bg-text-strong absolute bottom-[7px] left-1/2 z-20 h-[4px] w-[96px] -translate-x-1/2 rounded-full opacity-80" />
      </div>
    </div>
  );
}

/**
 * A phone beside its explanation: side by side once the column is wide enough, else the phone
 * stacks above. `aside` is usually an instrument card or a list of steps.
 */
export function PhoneBeside({
  label,
  phone,
  aside,
  footer,
}: {
  readonly label: string;
  readonly phone: ReactNode;
  readonly aside: ReactNode;
  readonly footer?: ReactNode;
}) {
  return (
    <figure aria-label={label} className="not-prose @container my-8">
      <div className="flex flex-col items-center gap-6 @[40rem]:flex-row @[40rem]:items-center">
        {phone}
        <div className="flex w-full min-w-0 flex-1 flex-col gap-3">{aside}</div>
      </div>
      {footer}
    </figure>
  );
}

/** Several phones in a row that wraps, centred: a gallery of one surface's states. */
export function PhoneRow({ children }: { readonly children: ReactNode }) {
  return <div className="flex flex-wrap items-start justify-center gap-6">{children}</div>;
}
