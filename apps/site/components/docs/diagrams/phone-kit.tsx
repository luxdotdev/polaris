"use client";

/**
 * The Mobile App's pieces for the phone figures, after `apps/mobile/src`: wells on the ground,
 * session rows (MX-I), the tab pill, buttons and the horizon strip, in the site's tokens.
 */
import { Celestial, cn, type SessionState } from "@polaris/ui";
import type { ReactNode } from "react";

/** The mono kicker over a group ("WORKING · 3"), as `SheetKicker` sets it. */
export function MKicker({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "text-text-subtle font-mono text-[10px] leading-4 tracking-[0.08em] uppercase",
        className
      )}
    >
      {children}
    </span>
  );
}

/** The four-point star: the Needs You mark in amber, or the Polaris mark. */
export function StarMark({
  size = 12,
  className,
}: {
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      className={cn("shrink-0 fill-current", className)}
    >
      <path d="M6 0L7.3 4.7 12 6 7.3 7.3 6 12 4.7 7.3 0 6 4.7 4.7Z" />
    </svg>
  );
}

type ButtonKind = "filled" | "outlined" | "quiet" | "starlight";

const BUTTON: Record<ButtonKind, string> = {
  filled: "bg-text-strong text-ground",
  outlined: "border border-hairline text-text-default",
  quiet: "text-text-subtle",
  starlight: "bg-starlight text-ground",
};

/** A phone button, as Home's approval actions draw them; Approve is filled white. */
export function MButton({
  kind = "outlined",
  children,
  onClick,
  disabled = false,
  className,
}: {
  readonly kind?: ButtonKind;
  readonly children: ReactNode;
  readonly onClick?: () => void;
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled || onClick === undefined}
      onClick={onClick}
      className={cn(
        "inline-flex h-[28px] items-center justify-center rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-opacity",
        "focus-visible:outline-starlight focus-visible:outline-2 focus-visible:outline-offset-2",
        "enabled:cursor-pointer enabled:hover:opacity-85 disabled:cursor-default",
        disabled && "opacity-45",
        BUTTON[kind],
        className
      )}
    >
      {children}
    </button>
  );
}

export interface RowMock {
  readonly key: string;
  readonly title: string;
  readonly state: SessionState;
  readonly harness?: string;
  readonly body?: string;
  /** The coloured state words at the head of the meta line ("Wants to run a command"). */
  readonly lead?: string;
  /** The rest of the meta line, subtle ("turn 12 · lucas-rpi"). */
  readonly rest: string;
  readonly age?: string;
}

const LEAD_TONE: Partial<Record<SessionState, string>> = {
  "needs-you": "text-needs-you-text",
  failed: "text-failed-text",
};

/** A session row as a well on the ground (MX-I): celestial, title, meta line and age. */
export function SessionRow({ row }: { readonly row: RowMock }) {
  return (
    <div
      className={cn(
        "bg-panel flex items-start gap-2.5 rounded-[14px] px-3 py-2.5",
        row.state === "working" && "bg-well-raised"
      )}
    >
      <Celestial
        body={row.body ?? "ringed"}
        harness={row.harness ?? "claude"}
        size={24}
        working={row.state === "working"}
        dormant={row.state === "dormant"}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <span className="text-text-strong min-w-0 flex-1 truncate text-[14px] leading-[19px] font-medium">
            {row.title}
          </span>
          {row.age === undefined ? null : (
            <span className="text-text-subtle pt-px font-mono text-[10.5px] tabular-nums">
              {row.age}
            </span>
          )}
        </div>
        <p className="truncate text-[12px] leading-4">
          {row.lead === undefined ? null : (
            <span className={cn("font-medium", LEAD_TONE[row.state] ?? "text-text-default")}>
              {row.lead}
              {row.rest === "" ? "" : " · "}
            </span>
          )}
          <span className="text-text-subtle">{row.rest}</span>
        </p>
      </div>
    </div>
  );
}

function TabGlyph({ d }: { readonly d: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" aria-hidden="true">
      <path
        d={d}
        className="fill-none stroke-current"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export type MobileTab = "sessions" | "review" | "settings";

const TABS: ReadonlyArray<readonly [MobileTab, string, string]> = [
  ["sessions", "Sessions", "M4 4h12v9H9l-4 3v-3H4z"],
  ["review", "Review", "M5 3h10v14H5zM8 8h4M8 11h4"],
  [
    "settings",
    "Settings",
    "M10 6.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7zM10 2.8v2.1M10 15.1v2.1M2.8 10h2.1M15.1 10h2.1",
  ],
];

/** The floating tab pill: Sessions, Review (with its count), Settings, and New in Starlight. */
export function TabBar({
  active = "sessions",
  reviewCount = 0,
}: {
  readonly active?: MobileTab;
  readonly reviewCount?: number;
}) {
  return (
    <div className="absolute inset-x-0 bottom-[18px] z-10 flex items-center justify-center gap-2 px-4">
      <div className="bg-panel border-hairline flex h-[46px] flex-1 items-center justify-around rounded-full border px-1">
        {TABS.map(([tab, label, d]) => (
          <span
            key={tab}
            className={cn(
              "flex flex-col items-center gap-0.5 text-[9.5px] font-medium",
              tab === active ? "text-text-strong" : "text-text-subtle"
            )}
          >
            <TabGlyph d={d} />
            {tab === "review" && reviewCount > 0 ? `${label} · ${reviewCount}` : label}
          </span>
        ))}
      </div>
      <span className="bg-starlight text-ground grid size-[46px] place-items-center rounded-full">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 3v10M3 8h10"
            className="stroke-current"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </div>
  );
}

const RIDGE =
  "M0 30V20h8v-2h10v-3h8v2h12v-4h10v-3h6v2h12v4h10v-2h14v-5h8v2h10v3h12v-2h10v4h8v3h14v-4h10v-6h8v2h10v4h12v2h10v-2h12v3h10v3h12v-3h8v2h12v8z";

/** The horizon strip along the foot of a top-level screen, its hills in the theme's tone. */
export function Ridge({
  className,
  fade = true,
}: {
  readonly className?: string;
  /** Fades what sits above into the ground; off inside a panel, whose fill differs. */
  readonly fade?: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("pointer-events-none absolute inset-x-0 bottom-0 h-[110px]", className)}
    >
      {fade ? (
        <div className="from-ground via-ground/85 absolute inset-0 bg-linear-to-t to-transparent" />
      ) : null}
      <svg
        viewBox="0 0 274 30"
        preserveAspectRatio="none"
        className="absolute inset-x-0 bottom-0 h-[44px] w-full [shape-rendering:crispEdges]"
      >
        <path
          d={RIDGE}
          style={{ fill: "color-mix(in oklab, var(--color-starlight) 14%, var(--color-ground))" }}
        />
      </svg>
    </div>
  );
}

/** A large iOS title row, with optional trailing pills. */
export function LargeTitle({
  children,
  trailing,
}: {
  readonly children: ReactNode;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="flex min-h-[38px] items-center justify-between gap-2 px-4">
      <h4 className="text-text-strong text-[27px] leading-[34px] font-bold tracking-[-0.01em]">
        {children}
      </h4>
      {trailing}
    </div>
  );
}

/** A rounded pill on the ground (the hosts pill, a workspace chip). */
export function Pill({
  children,
  active = false,
}: {
  readonly children: ReactNode;
  readonly active?: boolean;
}) {
  return (
    <span
      className={cn(
        "border-hairline inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium whitespace-nowrap",
        active ? "bg-raised text-text-strong" : "bg-panel text-text-default"
      )}
    >
      {children}
    </span>
  );
}
