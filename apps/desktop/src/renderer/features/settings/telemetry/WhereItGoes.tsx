/**
 * The still diagram in Where it goes (Paper T1): each Host with its last report hour, into
 * polaris.lux.dev, then Reports and CPU profiles. It never animates (DESIGN.md, Product telemetry).
 * Rows and gaps follow the density tokens; below 36rem the lanes stack and the curves give way.
 */
import { cn } from "@polaris/ui";
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { HostNode } from "./model.ts";

const SOLID = "bg-raised border-solid border-[light-dark(#00000014,#ffffff14)]";

const DASHED = "border-dashed border-[light-dark(#00000026,#ffffff29)]";

const MONO = "font-mono text-[10px] leading-3 tracking-[0.06em]";

/** Paper's 36px node at Calm, 4px taller than a row at every density. */
const NODE_H = "h-[calc(var(--spacing-row)+4px)]";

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
      "px-row-x flex items-center gap-2 rounded-[10px] border",
      NODE_H,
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

/** Curves across a gap, drawn over its cell so they never size it; strokes keep their weight. */
const Links = ({
  links,
  height,
  svgRef,
}: {
  readonly links: ReadonlyArray<Link>;
  readonly height: number;
  readonly svgRef?: RefObject<HTMLDivElement | null>;
}) => (
  <div ref={svgRef} className="relative hidden @[36rem]:block">
    <svg
      aria-hidden
      className="absolute inset-0 h-full w-full"
      viewBox={`0 0 100 ${Math.max(height, 1)}`}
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
  </div>
);

/** The vertical stand-in for the curves when the lanes stack. */
const Drop = ({ dashed }: { readonly dashed: boolean }) => (
  <span
    aria-hidden
    className={cn(
      "mx-auto block h-[calc(var(--spacing-gap)*2)] w-0 border-l @[36rem]:hidden",
      dashed ? DASHED : "border-text-subtle border-solid"
    )}
  />
);

const Output = ({
  name,
  on,
  kept,
}: {
  readonly name: string;
  readonly on: boolean;
  readonly kept: string;
}) => (
  <div data-testid="telemetry-output" data-on={on}>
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

interface Geometry {
  readonly height: number;
  readonly ins: ReadonlyArray<number>;
  readonly hub: number;
  readonly outs: readonly [number, number];
}

const NO_GEOMETRY: Geometry = { height: 0, ins: [], hub: 0, outs: [0, 0] };

const middle = (el: Element | null | undefined, top: number) => {
  const r = el?.getBoundingClientRect();

  return r === undefined ? 0 : r.top + r.height / 2 - top;
};

/** Where each lane's centre sits against the curves, measured so any density lines up. */
const useGeometry = (root: RefObject<HTMLDivElement | null>, lanes: number) => {
  const svg = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState(NO_GEOMETRY);

  useLayoutEffect(() => {
    const measure = () => {
      const box = svg.current?.getBoundingClientRect();

      if (root.current === null || box === undefined || box.height === 0) return;
      const at = (selector: string) => [...(root.current?.querySelectorAll(selector) ?? [])];

      setGeometry({
        height: box.height,
        ins: at("[data-testid=telemetry-node]").map((el) => middle(el, box.top)),
        hub: middle(at("[data-hub]")[0], box.top),
        outs: [
          middle(at("[data-testid=telemetry-output]")[0], box.top),
          middle(at("[data-testid=telemetry-output]")[1], box.top),
        ],
      });
    };

    measure();

    if (typeof ResizeObserver === "undefined" || root.current === null) return;
    const observer = new ResizeObserver(measure);
    observer.observe(root.current);

    return () => observer.disconnect();
  }, [root, lanes]);

  return { svg, geometry };
};

export interface WhereItGoesProps {
  readonly hosts: ReadonlyArray<HostNode>;
  /** Some Host reports usage metrics or crash reports and is sending: Reports is solid. */
  readonly reports: boolean;
  readonly profiles: boolean;
}

export const WhereItGoes = ({ hosts, reports, profiles }: WhereItGoesProps) => {
  const root = useRef<HTMLDivElement>(null);
  const { svg, geometry } = useGeometry(root, hosts.length);
  const anySending = hosts.some((h) => h.tone === "sending");

  const ins = hosts.map((h, i) => ({
    from: geometry.ins[i] ?? 0,
    to: geometry.hub,
    dashed: h.tone !== "sending",
  }));

  const outs = [
    { from: geometry.hub, to: geometry.outs[0], dashed: !reports },
    { from: geometry.hub, to: geometry.outs[1], dashed: !profiles },
  ];

  return (
    <div ref={root} data-testid="telemetry-map" className="bg-well @container rounded-[12px]">
      <div className="px-panel pb-panel grid grid-cols-1 pt-2.5 @[36rem]:grid-cols-[minmax(160px,248px)_minmax(24px,1fr)_148px_minmax(24px,1fr)_minmax(160px,224px)] @[36rem]:px-6">
        <p className={cn(MONO, "text-text-subtle col-span-full pb-[calc(var(--spacing-gap)+4px)]")}>
          ROLLED UP HOURLY ON EACH DEVICE
        </p>
        <ul className="flex min-w-0 flex-col justify-center gap-[calc(var(--spacing-gap)*2)]">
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
        <Drop dashed={!anySending} />
        <Links links={ins} height={geometry.height} svgRef={svg} />
        <div className="flex items-center justify-center">
          <div
            data-hub=""
            className="bg-raised py-gap flex w-[148px] flex-col items-center justify-center gap-1 rounded-[12px] border border-[light-dark(#0000001f,#ffffff1f)] @[36rem]:w-full"
          >
            <span className="text-caption text-text-strong flex items-center gap-1.5 font-medium">
              <Star size={12} />
              polaris.lux.dev
            </span>
            <span className={cn(MONO, "text-text-subtle")}>IP DROPPED</span>
          </div>
        </div>
        <Drop dashed={!reports && !profiles} />
        <Links links={outs} height={geometry.height} />
        <div className="gap-section flex min-w-0 flex-col justify-center @max-[36rem]:gap-[calc(var(--spacing-gap)*2)]">
          <Output name="Reports" on={reports} kept="90 DAYS, THEN TOTALS" />
          <Output name="CPU profiles" on={profiles} kept="30 DAYS" />
        </div>
      </div>
    </div>
  );
};
