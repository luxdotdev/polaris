"use client";

/**
 * Polaris outside the app (MX-AW to MX-BA): the aggregate Live Activity, its Needs You takeover,
 * the Dynamic Island and the medium home-screen widget, one at a time.
 */
import { Celestial, cn, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import { PhoneBeside, PhoneFrame } from "./phone-frame";
import { MKicker, Ridge, StarMark } from "./phone-kit";
import { LockClock, Wallpaper } from "./phone-lock";

export type Surface = "live" | "takeover" | "island" | "widget";

const PANEL = "bg-panel border border-hairline";

function Working() {
  return (
    <span className="flex -space-x-1">
      <Celestial body="banded" harness="claude" size={16} working />
      <Celestial body="storm" harness="codex" size={16} working />
      <Celestial body="cratered" harness="claude" size={16} working />
    </span>
  );
}

/** The Live Activity: what works on every host, the newest step, the horizon strip. */
function LiveActivity() {
  return (
    <div className={cn("relative overflow-hidden rounded-[22px] px-3.5 pt-3 pb-9", PANEL)}>
      <div className="flex items-center gap-2">
        <Working />
        <span className="text-text-strong flex-1 text-[14px] font-semibold">3 working</span>
        <span className="text-text-subtle font-mono text-[11px] tabular-nums">18m</span>
      </div>
      <p className="text-text-strong mt-2 truncate text-[13px] font-medium">Write the relay docs</p>
      <p className="text-text-subtle truncate font-mono text-[11px]">Edit apps/relay/README.md</p>
      <MKicker className="mt-1 block">Polaris · 2 hosts</MKicker>
      <Ridge className="h-[30px]" fade={false} />
    </div>
  );
}

function Pill({
  children,
  tone,
}: {
  readonly children: string;
  readonly tone: "strong" | "plain" | "deny";
}) {
  return (
    <span
      className={cn(
        "flex h-[30px] items-center justify-center rounded-full px-2 text-[11.5px] font-semibold whitespace-nowrap",
        tone === "strong" ? "bg-text-strong text-ground flex-1" : "bg-raised flex-1",
        tone === "plain" && "text-text-strong",
        tone === "deny" && "text-failed-text max-w-[64px]"
      )}
    >
      {children}
    </span>
  );
}

/** The Needs You takeover: the oldest waiting request, answerable on the lock screen. */
function Takeover({ island = false }: { readonly island?: boolean }) {
  return (
    <div
      className={cn("flex flex-col gap-1.5", island ? "p-3.5" : cn("rounded-[22px] p-3.5", PANEL))}
    >
      <div className="flex items-center gap-1.5">
        <StarMark size={12} className="text-needs-you" />
        <span
          className={cn(
            "flex-1 text-[13.5px] font-semibold",
            island ? "text-[#fff]" : "text-text-strong"
          )}
        >
          Claude Code needs you
        </span>
        <span className="text-needs-you-text font-mono text-[11px]">+1 more</span>
      </div>
      <p className={cn("truncate text-[12px]", island ? "text-[#ffffffb3]" : "text-text-subtle")}>
        mac-studio · Migrate billing schema
      </p>
      <p
        className={cn(
          "truncate rounded-[8px] px-2 py-1 font-mono text-[11px]",
          island ? "bg-[#ffffff1a] text-white" : "bg-well text-text-default"
        )}
      >
        bun run db:migrate
      </p>
      <div className="mt-1 flex gap-1.5">
        <Pill tone="strong">Approve</Pill>
        <Pill tone="plain">Always here</Pill>
        <Pill tone="deny">Deny</Pill>
      </div>
    </div>
  );
}

/** The compact island: a working celestial on the left, the count and time on the right. */
function CompactIsland() {
  return (
    <div className="flex h-[28px] items-center justify-between px-2">
      <Celestial body="banded" harness="claude" size={16} working />
      <span className="font-mono text-[11px] text-[#ffffffe6] tabular-nums">3 · 18m</span>
    </div>
  );
}

const ICON = "bg-fill-selected aspect-square rounded-[12px]";

function HomeIcons({ count }: { readonly count: number }) {
  return (
    <div className="grid grid-cols-4 gap-3.5 px-5">
      {Array.from({ length: count }, (_, i) => (
        <span key={i} className={ICON} />
      ))}
    </div>
  );
}

const ROWS: ReadonlyArray<readonly [string, string, boolean]> = [
  ["Migrate billing schema", "4m", true],
  ["Write the relay docs", "turn 12", false],
  ["Fix the flaky login test", "turn 3", false],
];

/** W2: the summary under the needs you mark, Home's top three rows, the horizon strip. */
function HomeWidget() {
  return (
    <div className={cn("relative mx-4 overflow-hidden rounded-[22px] px-3.5 pt-3 pb-8", PANEL)}>
      <p className="flex items-center gap-1.5 text-[12.5px] font-medium">
        <StarMark size={11} className="text-needs-you" />
        <span className="text-needs-you-text">1 need you</span>
        <span className="text-text-subtle">· 3 working</span>
      </p>
      <ul className="mt-2 flex flex-col gap-1">
        {ROWS.map(([title, meta, needs]) => (
          <li key={title} className="flex items-center gap-2 text-[12px]">
            {needs ? (
              <StarMark size={10} className="text-needs-you" />
            ) : (
              <Celestial body="cratered" harness="claude" size={16} working />
            )}
            <span className="text-text-strong min-w-0 flex-1 truncate">{title}</span>
            <span className="text-text-subtle font-mono text-[10.5px]">{meta}</span>
          </li>
        ))}
      </ul>
      <Ridge className="h-[26px]" fade={false} />
    </div>
  );
}

const TEXT: Record<Surface, { readonly kicker: string; readonly text: string }> = {
  live: {
    kicker: "Live Activity",
    text: "One Live Activity covers every host. It shows how many agents work, for how long, and the newest step. It starts when an agent works or waits on you, and ends after every host is idle for 10 minutes.",
  },
  takeover: {
    kicker: "Needs you takeover",
    text: "When a request waits, it takes over the Live Activity. Approve, Always here and Deny work from here, after Face ID. A question, or a command too long to show whole, offers Answer in Polaris instead, which opens its agent session.",
  },
  island: {
    kicker: "Dynamic Island",
    text: "The compact island shows a working celestial, the count and the time. A new request takes over the island the same way it takes over the lock screen.",
  },
  widget: {
    kicker: "Home-screen widget",
    text: "The medium widget shows the summary and Home's top three agent sessions. Tap a row to open that agent session. Tap anywhere else to open Home.",
  },
};

export function SurfaceScreen({ surface }: { readonly surface: Surface }) {
  if (surface === "widget")
    return (
      <div className="flex flex-col gap-4 pt-4">
        <HomeIcons count={4} />
        <HomeWidget />
        <HomeIcons count={8} />
      </div>
    );

  if (surface === "island")
    return (
      <div className="flex h-full flex-col gap-4 pt-3">
        <HomeIcons count={16} />
        <div className="bg-panel mx-3 mt-auto mb-5 rounded-[26px] py-3">
          <HomeIcons count={4} />
        </div>
      </div>
    );

  return (
    <div className="relative isolate flex h-full flex-col px-3">
      <Wallpaper />
      <LockClock
        widget={
          surface === "takeover" ? (
            <span>
              ✦ <span className="text-needs-you-text">1 need you</span> · 3 working
            </span>
          ) : (
            <span>✦ 3 working</span>
          )
        }
      />
      <div className="mt-auto mb-16">{surface === "live" ? <LiveActivity /> : <Takeover />}</div>
    </div>
  );
}

/** The four surfaces outside the app, picked with a segmented control. */
export function PhoneSurfaces() {
  const [surface, setSurface] = useState<Surface>("live");
  const island = surface === "island";

  return (
    <PhoneBeside
      label="The Live Activity, the Dynamic Island and the home-screen widget"
      phone={
        <PhoneFrame
          label={`The ${TEXT[surface].kicker} on an iPhone`}
          lockScreen={surface === "live" || surface === "takeover"}
          island={island ? <CompactIsland /> : undefined}
        >
          <SurfaceScreen surface={surface} />
        </PhoneFrame>
      }
      aside={
        <>
          <SegmentedControl
            aria-label="Surface"
            variant="well"
            value={surface}
            onValueChange={setSurface}
            options={[
              { value: "live", label: "Lock screen" },
              { value: "takeover", label: "Needs you" },
              { value: "island", label: "Island" },
              { value: "widget", label: "Widget" },
            ]}
          />
          <MKicker>{TEXT[surface].kicker}</MKicker>
          <p aria-live="polite" className="text-site-copy text-[15px] leading-6">
            {TEXT[surface].text}
          </p>
          {island ? (
            <div className="mt-2 max-w-[300px] overflow-hidden rounded-[26px] bg-[#000]">
              <Takeover island />
            </div>
          ) : null}
        </>
      }
    />
  );
}
