"use client";

/**
 * Linking the phone (MX-AH to MX-AM): Settings → Devices shows a one-time QR code, the phone
 * scans it, links through the Polaris Relay, and Home fills with the hosts' agent sessions.
 */
import { cn, Dither, InstrumentCard, Kicker } from "@polaris/ui";
import type { ReactNode } from "react";
import { StepButtons, useStepper, WellBody } from "./instrument";
import { PhoneBeside, PhoneFrame } from "./phone-frame";
import {
  LargeTitle,
  MKicker,
  Pill,
  Ridge,
  type RowMock,
  SessionRow,
  StarMark,
  TabBar,
} from "./phone-kit";

const STEPS = 4;

const N = 21;

/** A QR-like grid: the three finder squares and a fixed scatter. It encodes nothing. */
const CELLS: ReadonlyArray<readonly [number, number]> = (() => {
  const out: Array<readonly [number, number]> = [];

  const finder = (x: number, y: number) =>
    (x < 7 && y < 7) || (x >= N - 7 && y < 7) || (x < 7 && y >= N - 7);

  const ring = (x: number, y: number) => {
    const fx = x >= N - 7 ? x - (N - 7) : x;
    const fy = y >= N - 7 ? y - (N - 7) : y;
    const edge = fx === 0 || fy === 0 || fx === 6 || fy === 6;
    const core = fx >= 2 && fx <= 4 && fy >= 2 && fy <= 4;

    return edge || core;
  };

  for (let y = 0; y < N; y += 1)
    for (let x = 0; x < N; x += 1) {
      const on = finder(x, y) ? ring(x, y) : (x * 7 + y * 13 + x * y) % 5 < 2;

      if (on) out.push([x, y]);
    }

  return out;
})();

function Qr({ size, dim = false }: { readonly size: number; readonly dim?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={`-1 -1 ${N + 2} ${N + 2}`}
      aria-hidden="true"
      className={cn(
        "shrink-0 rounded-[6px] bg-[#fff] [shape-rendering:crispEdges]",
        dim && "opacity-40"
      )}
    >
      {CELLS.map(([x, y]) => (
        <rect key={`${x}.${y}`} x={x} y={y} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
}

/** The Polaris star in the sky: it stays put and only its light changes. */
function SkyStar({ light }: { readonly light: "rest" | "twinkle" | "bright" }) {
  return (
    <div className="relative grid h-[92px] place-items-center">
      {light === "twinkle" ? (
        <span className="absolute">
          <Dither hue="starlight" size={36} moving intensity={0.45} />
        </span>
      ) : null}
      <StarMark
        size={light === "bright" ? 34 : 26}
        className={cn(
          "relative transition-all duration-500",
          light === "rest" ? "text-text-default" : "text-starlight"
        )}
      />
    </div>
  );
}

function Sheet({ children }: { readonly children: ReactNode }) {
  return (
    <div className="bg-panel border-hairline relative z-10 mt-auto flex flex-col gap-3 rounded-t-[26px] border-t px-4 pt-2 pb-8">
      <span className="bg-text-faint mx-auto h-[4px] w-9 rounded-full" />
      {children}
    </div>
  );
}

function Viewfinder({ seen }: { readonly seen: boolean }) {
  return (
    <div className="bg-ground relative grid h-[150px] place-items-center overflow-hidden rounded-[16px]">
      {seen ? <Qr size={92} /> : null}
      <span className="border-text-strong absolute inset-6 rounded-[10px] border-2 border-dashed opacity-60" />
    </div>
  );
}

function ScanStep({ seen }: { readonly seen: boolean }) {
  return (
    <Sheet>
      <MKicker>Scan from your Mac</MKicker>
      <Viewfinder seen={seen} />
      <p className="text-text-default text-[12.5px] leading-[17px]">
        On your Mac, open Polaris → Settings → Devices and scan the code.
      </p>
      <span className="border-hairline text-text-default flex h-[34px] items-center justify-center rounded-full border text-[12.5px] font-medium">
        Paste a link instead
      </span>
    </Sheet>
  );
}

function Machines() {
  return (
    <div className="relative z-10 mt-auto mb-[172px] flex justify-center gap-10">
      {["mac-studio", "devbox"].map((name) => (
        <span key={name} className="flex flex-col items-center gap-1.5">
          <span className="border-text-subtle bg-panel h-[18px] w-[26px] rounded-[2px] border" />
          <span className="text-text-subtle font-mono text-[10px]">{name}</span>
        </span>
      ))}
    </div>
  );
}

function LinkScreen({ index }: { readonly index: number }) {
  const linking = index === 1;
  const linked = index === 2;

  return (
    <div className="relative flex h-full flex-col">
      <div className="px-5 pt-4">
        <h4 className="text-text-strong text-[25px] leading-[31px] font-bold">Link this iPhone</h4>
        <p className="text-text-subtle mt-1.5 text-[13px] leading-[18px]">
          Your agent sessions run on your Mac. Link it to follow them and answer from here.
        </p>
      </div>
      <SkyStar light={linked ? "bright" : linking ? "twinkle" : "rest"} />
      {linked ? <Machines /> : null}
      <Ridge className={cn("h-[80px]", index === 0 ? "bottom-[300px]" : "bottom-[150px]")} />
      {index === 0 ? <ScanStep seen={false} /> : null}
      {linking || linked ? (
        <Sheet>
          <p className="text-text-strong pt-2 text-center text-[15px] font-semibold">
            {linked ? "Linked this iPhone" : "Found 2 hosts on mac-studio"}
          </p>
          {linked ? null : (
            <p className="text-text-subtle text-center text-[12.5px]">
              Linking through the Polaris Relay…
            </p>
          )}
        </Sheet>
      ) : null}
    </div>
  );
}

const HOME: readonly RowMock[] = [
  {
    key: "billing",
    title: "Migrate billing schema",
    state: "working",
    body: "banded",
    rest: "Applying the migration · turn 7 · mac-studio",
  },
  {
    key: "flake",
    title: "Fix the flaky login test",
    state: "working",
    harness: "codex",
    body: "storm",
    rest: "Starting from main · turn 3 · devbox",
  },
  {
    key: "docs",
    title: "Write the relay docs",
    state: "idle",
    body: "cratered",
    lead: "Idle",
    rest: "turn 12 · mac-studio",
    age: "1h",
  },
];

function HomeScreen() {
  return (
    <div className="flex flex-col gap-2.5 pt-1">
      <LargeTitle trailing={<Pill>2 hosts</Pill>}>Sessions</LargeTitle>
      <p className="text-text-subtle px-4 text-[12px]">2 working</p>
      <div className="flex flex-col gap-1.5 px-3 pt-1">
        <MKicker className="px-1">Working · 2</MKicker>
        {HOME.slice(0, 2).map((row) => (
          <SessionRow key={row.key} row={row} />
        ))}
        <MKicker className="px-1 pt-2">Recent</MKicker>
        {HOME.slice(2).map((row) => (
          <SessionRow key={row.key} row={row} />
        ))}
      </div>
      <Ridge />
      <TabBar />
    </div>
  );
}

const STORY: ReadonlyArray<{ readonly kicker: string; readonly text: string }> = [
  {
    kicker: "On your Mac",
    text: "In Settings → Devices, choose Link a device. Polaris shows a QR code. On the phone, the first screen asks you to scan it.",
  },
  {
    kicker: "Scan",
    text: "The phone reads the code, names the hosts it found, and links through the Polaris Relay. The star twinkles while it works.",
  },
  {
    kicker: "Linked",
    text: "The star brightens and the hosts appear on the horizon. The app moves on by itself, with no button to press.",
  },
  {
    kicker: "Home",
    text: "Home fills with the agent sessions on both hosts. On the Mac, the phone is now a linked device.",
  },
];

function DesktopCard({ index }: { readonly index: number }) {
  const linked = index >= 2;

  return (
    <InstrumentCard
      className="w-full max-w-full"
      header={{ title: "Settings → Devices", state: linked ? "1 device" : "linking" }}
      wells={[
        <WellBody key="devices">
          <Kicker parts={["Linked devices"]} />
          {linked ? (
            <div className="flex items-center justify-between gap-3 py-1">
              <div className="min-w-0">
                <p className="text-body text-text-strong">iPhone</p>
                <p className="text-caption text-text-subtle">Linked Dec 4 · last seen just now</p>
              </div>
              <span className="text-caption text-text-default border-hairline rounded-control border px-2 py-0.5">
                Unlink
              </span>
            </div>
          ) : (
            <div className="flex gap-4 py-1">
              <Qr size={96} dim={index === 1} />
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="text-body text-text-strong font-medium">
                  Scan with Polaris on your phone
                </p>
                <p className="text-caption text-text-subtle">
                  It links once and reaches mac-studio and devbox through the Polaris Relay. The
                  code works once, for 5 minutes.
                </p>
                <p className="text-caption text-text-subtle font-mono">polaris-link:v2:•••</p>
              </div>
            </div>
          )}
        </WellBody>,
      ]}
      footer={{
        status: linked ? "each one can do anything you can do here" : "4:58 left",
      }}
    />
  );
}

/** Linking, step by step: the Mac's QR code beside the phone that scans it. */
export function PhoneLinkFlow() {
  const { index, last, go, onKeyDown } = useStepper(STEPS);
  const story = STORY[index];

  return (
    <div onKeyDown={onKeyDown} tabIndex={-1} className="outline-none">
      <PhoneBeside
        label="Link the phone: scan the code from Settings → Devices"
        phone={
          <PhoneFrame label="The Mobile App's Link this iPhone screen">
            {index === 3 ? <HomeScreen /> : <LinkScreen index={index} />}
          </PhoneFrame>
        }
        aside={
          <>
            <MKicker>
              {index + 1} of {STEPS} · {story?.kicker}
            </MKicker>
            <p aria-live="polite" className="text-site-copy min-h-[72px] text-[15px] leading-6">
              {story?.text}
            </p>
            <DesktopCard index={index} />
            <span className="flex justify-end">
              <StepButtons index={index} last={last} go={go} />
            </span>
          </>
        }
      />
    </div>
  );
}
