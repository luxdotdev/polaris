"use client";

import { Button, cn, Dither, InstallWell, Kicker } from "@polaris/ui";
import type { ReactNode } from "react";
import { HostGlyph, LINE, ServerGlyph, ThisMachine } from "./host-art";
import { InstrumentFigure, StepButtons, TickMeter, useStepper, WellBody } from "./instrument";

/** How the picture draws devbox and its route at a step. */
type Route = "none" | "broken" | "connected";

type Step = {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  readonly route: Route;
  /** The kicker under devbox in the picture. */
  readonly kicker: string;
  /** The footer, as the Hosts card counts hosts. */
  readonly status: string;
};

const steps: readonly Step[] = [
  {
    name: "Pick",
    title: "Pick an SSH alias",
    text: "Settings → Hosts → Add a host lists the aliases in ~/.ssh/config. Polaris never asks for an address or a key: ssh already knows them.",
    route: "none",
    kicker: "ssh alias",
    status: "connected",
  },
  {
    name: "Check",
    title: "Polaris checks the machine",
    text: "One SSH round trip finds the platform and looks for an installed daemon. There is none yet, so the host needs attention.",
    route: "broken",
    kicker: "needs attention",
    status: "1 of 2 connected · devbox needs attention",
  },
  {
    name: "Approve",
    title: "You approve the install",
    text: "The approval shows the platform, the version, the build's SHA-256 and where it installs. Only you can approve a first install, and only once.",
    route: "broken",
    kicker: "needs attention",
    status: "1 of 2 connected · devbox needs attention",
  },
  {
    name: "Install",
    title: "The daemon installs as a user service",
    text: "The build reaches devbox and its SHA-256 is checked there. Then polaris install sets the daemon up as a systemd --user unit, so it starts again after a reboot. No root.",
    route: "broken",
    kicker: "needs attention",
    status: "1 of 2 connected · devbox needs attention",
  },
  {
    name: "Connected",
    title: "devbox is connected",
    text: "The route is the SSH line now. Agent sessions on devbox appear next to your local ones, and keep working when your laptop sleeps.",
    route: "connected",
    kicker: "connected",
    status: "all 2 connected",
  },
];

const W = 420;

const H = 245;

const HOST_X = 210;

const BASE = 130;

const BUS = 146;

const TRUNK = 269;

const LAPTOP = 164;

const LINK = "color-mix(in oklab, var(--color-text-strong) 26%, transparent)";

const MONO = "fill-text-subtle font-mono text-[10px] tracking-[0.08em] uppercase";

/** devbox's drop to the shared line: broken while it isn't connected, lit when it is. */
function Drop({ route }: { readonly route: Route }) {
  if (route === "none") return null;
  const mid = (BASE + BUS) / 2;

  if (route === "broken")
    return (
      <>
        <path d={`M${HOST_X} ${BASE}V${BUS}`} style={{ stroke: LINE }} strokeDasharray="4 3" />
        <path
          d={`M${HOST_X - 5} ${mid - 2}h10M${HOST_X - 5} ${mid + 2}h10`}
          style={{ stroke: LINE }}
        />
      </>
    );

  return (
    <>
      <path d={`M${HOST_X} ${BASE}V${BUS}`} style={{ stroke: LINK }} strokeDasharray="2 2" />
      <rect
        x={HOST_X - 1}
        y={mid - 1}
        width={3}
        height={3}
        style={{ fill: "var(--color-starlight)" }}
      />
    </>
  );
}

/** The Hosts card's picture: devbox over its route to this laptop. */
function Picture({ step }: { readonly step: Step }) {
  const added = step.route !== "none";
  const lit = step.route === "connected";

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="mx-auto block w-full max-w-[420px]"
      role="img"
      aria-label={`devbox: ${step.kicker}. This Mac: connected.`}
    >
      <g className="[shape-rendering:crispEdges]">
        {added ? (
          <path
            d={`M${HOST_X} ${BUS}H${TRUNK}V${LAPTOP + 4}`}
            style={{ stroke: LINK }}
            strokeDasharray="2 2"
            fill="none"
          />
        ) : null}
        <g
          className="transition-opacity duration-200"
          style={{ opacity: lit ? 1 : "var(--opacity-dimmed)" }}
        >
          <Drop route={step.route} />
          {added ? (
            <HostGlyph art="server" at={{ x: HOST_X, y: BASE }} lit={lit} />
          ) : (
            <ServerGlyph at={{ x: HOST_X, y: BASE }} light={null} dashed />
          )}
        </g>
        <ThisMachine at={{ x: TRUNK, y: LAPTOP }} />
      </g>
      {added ? (
        <text x={HOST_X + 8} y={BUS + 14} className={MONO}>
          ssh
        </text>
      ) : null}
      <text
        x={HOST_X}
        y={28}
        textAnchor="middle"
        className={cn("text-[12px] font-medium", lit ? "fill-text-strong" : "fill-text-default")}
      >
        devbox
      </text>
      <text x={HOST_X} y={44} textAnchor="middle" className={MONO}>
        {step.kicker}
      </text>
      <text x={TRUNK + 44} y={LAPTOP + 32} className="fill-text-strong text-[12px] font-medium">
        This Mac
      </text>
      <text x={TRUNK + 44} y={LAPTOP + 48} className={MONO}>
        you · connected
      </text>
    </svg>
  );
}

const aliases = [
  { alias: "devbox", where: "lucas@devbox.lan" },
  { alias: "gpu-box", where: "ubuntu@10.0.4.12" },
  { alias: "pi", where: "pi@raspberrypi.local" },
] as const;

const SHA = "9f2c41e0 7b3da9c5 51e8f0a2 c4d917b6\n0e6a3f18 d2b7c95e 48a01f6c b3e5d270";

const facts = [
  { label: "Platform", value: "linux-x64" },
  { label: "Version", value: "polaris 0.12.3" },
  { label: "SHA-256", value: SHA },
  { label: "Installs to", value: "~/.polaris on devbox" },
];

/** A mock of what Settings → Hosts shows at each step, in the app's words. */
function Panel({ index, onNext }: { readonly index: number; readonly onNext: () => void }) {
  const panels: readonly (() => ReactNode)[] = [
    () => (
      <div className="flex flex-col gap-2">
        <ul role="radiogroup" aria-label="Host from ~/.ssh/config" className="flex flex-col">
          {aliases.map((a, i) => (
            <li
              key={a.alias}
              role="radio"
              aria-checked={i === 0}
              className={cn(
                "flex h-8 items-center gap-3 rounded-[6px] px-2.5",
                i === 0 && "bg-fill-selected"
              )}
            >
              <span className="text-text-strong w-20 shrink-0 font-mono text-[12px]">
                {a.alias}
              </span>
              <span className="text-caption text-text-subtle min-w-0 truncate">{a.where}</span>
            </li>
          ))}
        </ul>
        <span className="flex justify-end">
          <Button size="sm" variant="primary" onClick={onNext}>
            Add host
          </Button>
        </span>
      </div>
    ),
    () => (
      <Busy text="Checking devbox. Asking over SSH for the platform and any installed daemon." />
    ),
    () => (
      <div className="flex flex-col gap-2.5">
        <p className="text-body text-text-default">
          No Polaris daemon runs on devbox yet. Approve this build once; upgrades install on their
          own.
        </p>
        <InstallWell facts={facts} />
        <span className="flex flex-wrap gap-1.5">
          <Button size="sm" onClick={onNext}>
            Approve and install
          </Button>
          <Button size="sm" variant="ghost" disabled>
            Not now
          </Button>
        </span>
      </div>
    ),
    () => (
      <Busy text="Installing on devbox. Downloading the build on devbox and checking its SHA-256" />
    ),
    () => (
      <div className="flex h-8 items-center gap-3">
        <span className="text-body text-text-strong flex-1 font-medium">devbox</span>
        <span className="text-caption text-text-default">Connected</span>
        <span className="text-caption text-text-subtle tabular font-mono">14 ms</span>
      </div>
    ),
  ];

  const draw = panels[index];

  return (
    <div className="border-hairline rounded-[8px] border p-2.5">
      {draw === undefined ? null : draw()}
    </div>
  );
}

/** Work in progress: the still Starlight dither, never a guessed bar. */
function Busy({ text }: { readonly text: string }) {
  return (
    <p className="text-body text-text-default flex items-start gap-2 py-1">
      <span className="pt-1">
        <Dither hue="starlight" size={12} />
      </span>
      <span>{text}</span>
    </p>
  );
}

/** Adding a host, stepped from the SSH alias to Connected, as the Hosts card draws it. */
export function AddHostFlow() {
  const { index, last, go, onKeyDown } = useStepper(steps.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = steps[index] as Step;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="Adding a host. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="Adding a remote host, step by step"
        header={{
          title: (
            <>
              Hosts
              <span className="text-caption text-text-subtle ml-2 font-normal">Add a host</span>
            </>
          ),
          state: `${index + 1}/${steps.length}`,
        }}
        wells={[
          <div key="picture" className="px-2 py-3">
            <Picture step={step} />
          </div>,
          <WellBody key="text">
            <div className="flex items-center justify-between gap-3">
              <Kicker parts={[`step ${index + 1} of ${steps.length}`, step.name]} />
              <StepButtons index={index} last={last} go={go} />
            </div>
            <TickMeter
              count={steps.length}
              filled={index + 1}
              label="Steps"
              names={steps.map((s) => s.name)}
              onPick={go}
            />
            <div aria-live="polite" className="flex flex-col gap-1 pt-1">
              <p className="text-label text-text-strong">{step.title}</p>
              <p className="text-body text-text-default">{step.text}</p>
            </div>
            <Panel index={index} onNext={() => go(index + 1)} />
          </WellBody>,
        ]}
        footer={{ status: step.status }}
      />
    </section>
  );
}
