/**
 * The still diagram in Where it goes (Paper T1): each Host with its last report hour, into
 * polaris.lux.dev, then Reports and CPU profiles. It never animates (DESIGN.md, Product telemetry).
 */
import { cn } from "@polaris/ui";
import type { ReactNode } from "react";
import type { HostNode } from "./model.ts";

/** Paper T1's lanes: 36px nodes on a 52px pitch, under the 30px kicker. */
const PITCH = 52;

const NODE = 36;

const TOP = 30;

const BOTTOM = 16;

const SOLID = "bg-raised border-solid border-[light-dark(#00000014,#ffffff14)]";

const DASHED = "border-dashed border-[light-dark(#00000026,#ffffff29)]";

const MONO = "font-mono text-[10px] leading-3 tracking-[0.06em]";

const Node = ({
  dashed,
  className,
  children,
}: {
  readonly dashed: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) => (
  <div
    className={cn(
      "flex h-9 items-center gap-2 rounded-[10px] border px-3",
      dashed ? DASHED : SOLID,
      className
    )}
  >
    {children}
  </div>
);

/** The Polaris four-point star, the mark polaris.lux.dev carries. */
const Star = ({ size }: { readonly size: number }) => (
  <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="shrink-0">
    <path d="M6 0l1.3 4.7L12 6l-4.7 1.3L6 12l-1.3-4.7L0 6l4.7-1.3z" fill="currentColor" />
  </svg>
);

const HostBox = ({ host }: { readonly host: HostNode }) => {
  const off = host.tone !== "sending";

  return (
    <Node dashed={off} className="w-full">
      <span
        aria-hidden
        className={cn("size-2 shrink-0 rounded-[2px]", off && "opacity-(--opacity-dimmed)")}
        style={{ backgroundColor: host.colour }}
      />
      <span
        className={cn(
          "text-caption min-w-0 flex-1 truncate",
          off ? "text-text-subtle" : "text-text-default"
        )}
      >
        {host.name}
      </span>
      <span className={cn(MONO, "text-text-subtle shrink-0 tracking-normal")}>{host.fact}</span>
    </Node>
  );
};

interface Link {
  readonly from: number;
  readonly to: number;
  readonly dashed: boolean;
}

/** Curves across a gap stretched to its width; strokes keep their weight (non-scaling). */
const Links = ({
  links,
  height,
}: {
  readonly links: ReadonlyArray<Link>;
  readonly height: number;
}) => (
  <svg
    aria-hidden
    className="h-full w-full"
    viewBox={`0 0 100 ${height}`}
    preserveAspectRatio="none"
  >
    {links.map(({ from, to, dashed }, i) => (
      <path
        key={i}
        d={`M0 ${from}C55 ${from} 45 ${to} 100 ${to}`}
        fill="none"
        vectorEffect="non-scaling-stroke"
        strokeWidth={1.2}
        strokeDasharray={dashed ? "1 5" : undefined}
        className={dashed ? "stroke-[light-dark(#00000033,#ffffff33)]" : "stroke-text-subtle"}
      />
    ))}
  </svg>
);

const Output = ({
  y,
  name,
  on,
  kept,
}: {
  readonly y: number;
  readonly name: string;
  readonly on: boolean;
  readonly kept: string;
}) => (
  <div
    className="absolute inset-x-0"
    style={{ top: y - NODE / 2 }}
    data-testid="telemetry-output"
    data-on={on}
  >
    <Node dashed={!on}>
      <span
        className={cn(
          "text-caption flex-1 shrink-0 whitespace-nowrap",
          on ? "text-text-default" : "text-text-subtle"
        )}
      >
        {name}
      </span>
      <span className={cn(MONO, "text-text-subtle min-w-0 truncate")}>{on ? kept : "OFF"}</span>
    </Node>
  </div>
);

export interface WhereItGoesProps {
  readonly hosts: ReadonlyArray<HostNode>;
  /** Usage metrics or crash reports on: Reports is solid. */
  readonly reports: boolean;
  readonly profiles: boolean;
}

export const WhereItGoes = ({ hosts, reports, profiles }: WhereItGoesProps) => {
  const lanes = Math.max(hosts.length, 3);
  const height = TOP + lanes * PITCH - (PITCH - NODE) + BOTTOM;
  const hub = TOP + ((lanes - 1) * PITCH) / 2 + NODE / 2;
  const reportsY = hub - 42;
  const profilesY = hub + 44;

  const ins = hosts.map((h, i) => ({
    from: TOP + i * PITCH + NODE / 2,
    to: hub,
    dashed: h.tone !== "sending",
  }));

  const outs = [
    { from: hub, to: reportsY, dashed: !reports },
    { from: hub, to: profilesY, dashed: !profiles },
  ];

  return (
    <div
      data-testid="telemetry-map"
      className="bg-well relative grid grid-cols-[minmax(140px,192px)_minmax(24px,1fr)_148px_minmax(24px,1fr)_224px] rounded-[12px] px-6"
      style={{ height }}
    >
      <p className={cn(MONO, "text-text-subtle absolute top-2.5 left-6")}>
        ROLLED UP HOURLY ON EACH DEVICE
      </p>
      <ul className="flex min-w-0 flex-col" style={{ paddingTop: TOP, gap: PITCH - NODE }}>
        {hosts.map((host) => (
          <li
            key={host.key}
            data-testid="telemetry-node"
            data-host={host.key}
            data-tone={host.tone}
          >
            <HostBox host={host} />
          </li>
        ))}
      </ul>
      <Links links={ins} height={height} />
      <div className="relative">
        <div
          className="bg-raised absolute inset-x-0 flex h-[60px] flex-col items-center justify-center gap-1 rounded-[12px] border border-[light-dark(#0000001f,#ffffff1f)]"
          style={{ top: hub - 30 }}
        >
          <span className="text-caption text-text-strong flex items-center gap-1.5 font-medium">
            <Star size={12} />
            polaris.lux.dev
          </span>
          <span className={cn(MONO, "text-text-subtle")}>IP DROPPED</span>
        </div>
      </div>
      <Links links={outs} height={height} />
      <div className="relative min-w-0">
        <Output y={reportsY} name="Reports" on={reports} kept="90 DAYS, THEN TOTALS" />
        <Output y={profilesY} name="CPU profiles" on={profiles} kept="30 DAYS" />
      </div>
    </div>
  );
};
