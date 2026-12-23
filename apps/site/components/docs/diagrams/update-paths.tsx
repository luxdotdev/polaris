"use client";

import { Button, cn, Dither, Kicker, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import { HostGlyph, ThisMachine } from "./host-art";
import { InstrumentFigure, StepButtons, TickMeter, useStepper, WellBody } from "./instrument";

type Path = "app" | "daemon";

const NEW = "0.13.0";

const OLD = "0.12.3";

type AppStep = {
  readonly name: string;
  readonly title: string;
  readonly caption: string;
  readonly text: string;
  /** The download's share, while it downloads. */
  readonly fraction: number | null;
  readonly restart: boolean;
  readonly status: string;
};

const appSteps: readonly AppStep[] = [
  {
    name: "Download",
    title: `Downloading Polaris ${NEW}`,
    caption: "In the background · nothing to do yet",
    text: "Polaris checks for updates and downloads them in the background. No toast, no badge, no dialog.",
    fraction: 0.37,
    restart: false,
    status: `running ${OLD} · downloading ${NEW}`,
  },
  {
    name: "Ready",
    title: `Polaris ${NEW} is ready`,
    caption: "Installs when you restart or quit; agent sessions keep working",
    text: `Restart to update shows in the app menu (“Restart to update to ${NEW}”), in Settings → About and in the jump menu. Quit becomes Quit and update.`,
    fraction: null,
    restart: true,
    status: `running ${OLD} · ${NEW} ready`,
  },
  {
    name: "Restarted",
    title: `Polaris ${NEW} is up to date`,
    caption: "Checked today at 14:02",
    text: "Polaris restarts at once, with no countdown. Agent sessions run in the daemons, so they kept working through it.",
    fraction: null,
    restart: false,
    status: `running ${NEW}`,
  },
];

type HostView = {
  readonly version: string;
  readonly line: string;
  readonly busy: boolean;
  readonly lit: boolean;
};

type DaemonStep = {
  readonly name: string;
  readonly text: string;
  readonly mac: HostView;
  readonly devbox: HostView;
  readonly pi: HostView;
};

const piWaits: HostView = {
  version: OLD,
  line: `Upgrades to ${NEW} when it connects`,
  busy: false,
  lit: false,
};

const daemonSteps: readonly DaemonStep[] = [
  {
    name: "Carry",
    text: `The Desktop App ${NEW} carries daemon ${NEW}. Each host still runs ${OLD}.`,
    mac: { version: OLD, line: `${NEW} available`, busy: false, lit: true },
    devbox: { version: OLD, line: `${NEW} available`, busy: false, lit: true },
    pi: piWaits,
  },
  {
    name: "Download",
    text: "When a host connects with an older daemon, Polaris upgrades it, with no approval. devbox downloads the build itself and checks its SHA-256.",
    mac: { version: NEW, line: `Upgraded to ${NEW} · just now`, busy: false, lit: true },
    devbox: { version: OLD, line: `Downloading polaris ${NEW} on devbox`, busy: true, lit: true },
    pi: piWaits,
  },
  {
    name: "Switch",
    text: "The new daemon takes over from the old one in place, under the same process. Working agent sessions keep going.",
    mac: { version: NEW, line: `Upgraded to ${NEW} · just now`, busy: false, lit: true },
    devbox: {
      version: OLD,
      line: `Switching to ${NEW}; agent sessions keep going`,
      busy: true,
      lit: true,
    },
    pi: piWaits,
  },
  {
    name: "Done",
    text: `The All list in the top bar shows “Upgraded to ${NEW}” for an hour, and the host's row in Settings → Hosts for a day. There is no toast. pi upgrades when it is back.`,
    mac: { version: NEW, line: `Upgraded to ${NEW} · just now`, busy: false, lit: true },
    devbox: { version: NEW, line: `Upgraded to ${NEW} · just now`, busy: false, lit: true },
    pi: piWaits,
  },
];

/** The download's share as a 4px Starlight bar, as Settings → About draws it. */
function DownloadBar({ fraction }: { readonly fraction: number }) {
  return (
    <div
      role="progressbar"
      aria-label="Download"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
      className="bg-hairline h-1 overflow-clip rounded-[2px]"
    >
      <div
        className="bg-starlight h-full w-full origin-left transition-transform duration-200 ease-out"
        style={{ transform: `scaleX(${fraction})` }}
      />
    </div>
  );
}

/** Settings → About's update row at one step. */
function AppRow({ step, onRestart }: { readonly step: AppStep; readonly onRestart: () => void }) {
  return (
    <div className="flex flex-col gap-3 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5" role="status">
          <span className="text-body text-text-strong font-medium">{step.title}</span>
          <span className="text-caption text-text-subtle">{step.caption}</span>
        </div>
        {step.fraction === null ? null : (
          <span className="text-caption text-text-subtle tabular shrink-0 font-mono">
            48.5 of 131.0 MB · 37%
          </span>
        )}
        {step.restart ? (
          <span className="flex shrink-0 gap-1.5">
            <Button size="sm" variant="ghost" disabled>
              Release notes
            </Button>
            <Button size="sm" variant="primary" onClick={onRestart}>
              Restart to update
            </Button>
          </span>
        ) : null}
        {step.name === "Restarted" ? (
          <Button size="sm" disabled>
            Check now
          </Button>
        ) : null}
      </div>
      {step.fraction === null ? null : <DownloadBar fraction={step.fraction} />}
    </div>
  );
}

const W = 440;

const H = 150;

const MONO = "fill-text-subtle font-mono text-[10px] tracking-[0.08em] uppercase";

/** The three hosts, each with the daemon version it runs, in mono. */
function Machines({ step }: { readonly step: DaemonStep }) {
  const hosts = [
    { name: "devbox", art: "server", x: 110, view: step.devbox },
    { name: "pi", art: "board", x: 330, view: step.pi },
  ] as const;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="mx-auto block w-full max-w-[440px]"
      role="img"
      aria-label={`This Mac runs daemon ${step.mac.version}, devbox ${step.devbox.version}, pi ${step.pi.version} and offline.`}
    >
      <g className="[shape-rendering:crispEdges]">
        {hosts.map((h) => (
          <g key={h.name} style={{ opacity: h.view.lit ? 1 : "var(--opacity-dimmed)" }}>
            <HostGlyph art={h.art} at={{ x: h.x, y: 104 }} lit={h.view.lit} />
          </g>
        ))}
        <ThisMachine at={{ x: 220, y: 56 }} />
      </g>
      {[
        ...hosts.map((h) => ({ name: h.name, x: h.x, view: h.view })),
        { name: "This Mac", x: 220, view: step.mac },
      ].map((h) => (
        <g key={h.name}>
          <text
            x={h.x}
            y={h.name === "This Mac" ? 24 : 126}
            textAnchor="middle"
            className="fill-text-strong text-[12px] font-medium"
          >
            {h.name}
          </text>
          <text
            x={h.x}
            y={h.name === "This Mac" ? 40 : 142}
            textAnchor="middle"
            className={cn(MONO, h.view.version === NEW && "fill-text-strong")}
          >
            {h.name === "pi" ? `${h.view.version} · offline` : h.view.version}
          </text>
        </g>
      ))}
    </svg>
  );
}

/** Settings → Hosts' rows: each host's update line. */
function HostRows({ step }: { readonly step: DaemonStep }) {
  const rows = [
    ["This Mac", step.mac],
    ["devbox", step.devbox],
    ["pi", step.pi],
  ] as const;

  return (
    <ul className="divide-hairline flex flex-col divide-y">
      {rows.map(([name, view]) => (
        <li key={name} className="flex min-h-9 items-center gap-3 py-1.5">
          <span className="text-body text-text-strong w-24 shrink-0 truncate">{name}</span>
          <span className="text-caption text-text-default flex min-w-0 flex-1 items-center gap-2">
            {view.busy ? <Dither hue="starlight" size={10} /> : null}
            <span className="min-w-0">{view.line}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function useAppPath() {
  const stepper = useStepper(appSteps.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = appSteps[stepper.index] as AppStep;

  return {
    stepper,
    status: step.status,
    names: appSteps.map((s) => s.name),
    name: step.name,
    text: step.text,
    well: <AppRow step={step} onRestart={() => stepper.go(stepper.index + 1)} />,
  };
}

function useDaemonPath() {
  const stepper = useStepper(daemonSteps.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = daemonSteps[stepper.index] as DaemonStep;
  const upgraded = [step.mac, step.devbox, step.pi].filter((h) => h.version === NEW).length;

  return {
    stepper,
    status: `${upgraded} of 3 daemons on ${NEW} · pi offline`,
    names: daemonSteps.map((s) => s.name),
    name: step.name,
    text: step.text,
    well: (
      <div className="flex flex-col gap-1 px-2 pt-3 pb-1">
        <Machines step={step} />
        <div className="px-2">
          <HostRows step={step} />
        </div>
      </div>
    ),
  };
}

/** The two kinds of update side by side: the Desktop App's and each host's daemon. */
export function UpdatePaths() {
  const [path, setPath] = useState<Path>("app");
  const app = useAppPath();
  const daemon = useDaemonPath();
  const shown = path === "app" ? app : daemon;
  const { index, last, go, onKeyDown } = shown.stepper;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="Updates and daemon upgrades. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="The Desktop App update and the daemon upgrade"
        header={{
          title: "Updates",
          control: (
            <SegmentedControl
              aria-label="Which update"
              variant="well"
              value={path}
              onValueChange={setPath}
              options={[
                { value: "app", label: "Desktop App" },
                { value: "daemon", label: "Daemons" },
              ]}
            />
          ),
        }}
        wells={[
          shown.well,
          <WellBody key="text">
            <div className="flex items-center justify-between gap-3">
              <Kicker parts={[`step ${index + 1} of ${last + 1}`, shown.name]} />
              <StepButtons index={index} last={last} go={go} />
            </div>
            <TickMeter
              count={last + 1}
              filled={index + 1}
              label="Steps"
              names={shown.names}
              onPick={go}
            />
            <p aria-live="polite" className="text-body text-text-default pt-1">
              {shown.text}
            </p>
          </WellBody>,
        ]}
        footer={{ status: shown.status }}
      />
    </section>
  );
}
