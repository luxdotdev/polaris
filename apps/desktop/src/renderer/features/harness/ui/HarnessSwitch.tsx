/**
 * The model card's Harness switch (ENG-1061): the current Harness and the most recently used
 * ones that fit, up to three, as segments; the rest under More, in the Host's order.
 */
import type { HarnessKind } from "@polaris/protocol";
import {
  ChevronDownIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  harnessHue,
  hueVar,
  SegmentedControl,
} from "@polaris/ui";
import { useLayoutEffect, useRef, useState } from "react";
import { useApp } from "../../../shell/hooks.ts";
import {
  fitSegments,
  type HarnessOption,
  lastUsedOf,
  MAX_SWITCH_SEGMENTS,
  switchPriority,
} from "../model/options.ts";

export interface HarnessSwitchProps {
  readonly hostKey: string;
  readonly current: HarnessKind;
  /** The listed Harnesses, in the Host's order. */
  readonly options: ReadonlyArray<HarnessOption>;
  readonly onPick: (option: HarnessOption) => void;
  /** What picking one does ("Fork on Codex"), as its title. */
  readonly verb: (option: HarnessOption) => string;
}

const LABEL = "flex items-center gap-1.5 px-2.5 whitespace-nowrap";

/** The space between segments, and between the segments and More, in px. */
const GAP = 2;

/** The track's padding on both sides, in px. */
const TRACK = 6;

const Label = ({ kind, name }: { readonly kind: HarnessKind; readonly name: string }) => (
  <span className={LABEL}>
    <span className="size-2 shrink-0" style={{ background: hueVar(kind) }} />
    {name}
  </span>
);

/** The header's width left for the switch: its own, less its padding, gap and the title. */
const roomIn = (header: HTMLElement): number => {
  const style = getComputedStyle(header);
  const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const title = header.querySelector<HTMLElement>(":scope > div > span")?.scrollWidth ?? 0;

  return header.clientWidth - padding - gap - title;
};

/** As the card opened: a session's update never swaps a segment under the pointer. */
const useLastUsed = (hostKey: string) => {
  const sessions = useApp((s) => s.hostModels[hostKey]?.sessions);

  const [lastUsed] = useState(() =>
    lastUsedOf([...(sessions?.values() ?? [])].map((s) => s.session))
  );

  return lastUsed;
};

export const HarnessSwitch = ({ hostKey, current, options, onPick, verb }: HarnessSwitchProps) => {
  const lastUsed = useLastUsed(hostKey);
  const priority = switchPriority(options, lastUsed, current);

  const named = (kind: HarnessKind) =>
    options.find((o) => o.kind === kind)?.name ?? harnessHue(kind).name;

  const hostOrder = options.some((o) => o.kind === current)
    ? options.map((o) => o.kind)
    : [current, ...options.map((o) => o.kind)];

  const root = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(Math.min(MAX_SWITCH_SEGMENTS, priority.length));
  // The labels the measuring row holds; a change re-measures.
  const measured = priority.join(" ");

  useLayoutEffect(() => {
    const header = root.current?.closest<HTMLElement>('[data-slot="instrument-header"]');
    const probe = measure.current;

    if (header === null || header === undefined || probe === null) return undefined;

    const update = () => {
      const [more, ...labels] = [...probe.children].map((c) => c.getBoundingClientRect().width);
      const widths = labels.map((w) => w + GAP);

      setFit(fitSegments(widths, (more ?? 0) + GAP, roomIn(header) - TRACK));
    };

    update();

    if (typeof ResizeObserver === "undefined") return undefined;

    const observer = new ResizeObserver(update);

    observer.observe(header);
    observer.observe(probe);

    return () => observer.disconnect();
  }, [measured]);

  if (priority.length < 2) return null;

  const segmented = new Set(priority.slice(0, fit));
  const shown = hostOrder.filter((kind) => segmented.has(kind));
  const rest = options.filter((o) => !segmented.has(o.kind));

  const pick = (kind: HarnessKind) => {
    const option = options.find((o) => o.kind === kind);

    if (option !== undefined && kind !== current) onPick(option);
  };

  return (
    <div ref={root} className="bg-panel relative flex min-w-0 items-center rounded-full p-[3px]">
      {/* Clipped, so the wider measuring row never gives the card room to scroll sideways. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div
          ref={measure}
          className="text-caption invisible absolute top-0 left-0 flex w-max font-medium"
        >
          <span className={LABEL}>
            More
            <ChevronDownIcon size={12} />
          </span>
          {priority.map((kind) => (
            <Label key={kind} kind={kind} name={named(kind)} />
          ))}
        </div>
      </div>
      <SegmentedControl
        aria-label="Harness"
        pill
        variant="fill"
        className="w-auto bg-transparent p-0"
        value={current}
        onValueChange={pick}
        options={shown.map((kind) => {
          const option = options.find((o) => o.kind === kind);

          return {
            value: kind,
            label: (
              <span
                className={LABEL}
                title={option === undefined || kind === current ? undefined : verb(option)}
                data-testid={`pick-harness-${kind}`}
              >
                <span className="size-2 shrink-0" style={{ background: hueVar(kind) }} />
                {named(kind)}
              </span>
            ),
          };
        })}
      />
      {rest.length === 0 ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger
            className="text-caption text-text-subtle hover:text-text-default data-[state=open]:text-text-strong focus-visible:outline-starlight ml-0.5 flex h-7 shrink-0 cursor-default items-center gap-1.5 rounded-full px-2.5 font-medium outline-none focus-visible:outline-2"
            aria-label={`More harnesses: ${rest.map((o) => o.name).join(", ")}`}
            data-testid="more-harnesses"
          >
            More
            <ChevronDownIcon size={12} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {rest.map((o) => (
              <DropdownMenuItem
                key={o.kind}
                title={verb(o)}
                onSelect={() => pick(o.kind)}
                data-testid={`pick-harness-${o.kind}`}
              >
                <span className="size-2 shrink-0" style={{ background: hueVar(o.kind) }} />
                {o.name}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
};
