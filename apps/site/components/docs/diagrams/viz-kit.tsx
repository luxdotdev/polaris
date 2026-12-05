"use client";

/**
 * The visualization kit (`.pv-*`, packages/visualization/src/frame/kit-css.ts) redrawn as React
 * for the docs, on the app's tokens: `--pv-surface` is `well`, `--pv-accent` is series 1.
 */
import { cn, type CssVars } from "@polaris/ui";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useState,
} from "react";

export type PvMode = "inline" | "expanded";

/** `--pv-border-strong` and `--pv-track`: no single app token, so mixed from text-strong. */
export const PV_BORDER_STRONG = "color-mix(in oklab, var(--color-text-strong) 12%, transparent)";

export const PV_TRACK = "color-mix(in oklab, var(--color-text-strong) 9%, transparent)";

/** `--pv-series-1…5`: the context-category hues, in order (DESIGN.md, Visualizations). */
export const SERIES = [
  "var(--color-context-tools)",
  "var(--color-context-system)",
  "var(--color-context-mcp)",
  "var(--color-context-skills)",
  "var(--color-context-memory)",
] as const;

export const KICKER =
  "font-mono text-[11px] leading-[14px] font-medium tracking-[0.08em] uppercase";

/** A visualization's body: 13/20 text, blocks 14px apart (20px expanded), padding 16 (12 narrow). */
export function PvBody({
  mode,
  children,
}: {
  readonly mode: PvMode;
  readonly children: ReactNode;
}) {
  return (
    <div className="@container/pv">
      <div
        className={cn(
          "text-text-default flex flex-col text-[13px] leading-5",
          mode === "inline" ? "gap-3.5 p-3 @[480px]/pv:p-4" : "gap-5 p-6"
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function PvStats({ children }: { readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2">{children}</div>
  );
}

export function PvStat({
  label,
  value,
  sub,
}: {
  readonly label: string;
  readonly value: string;
  readonly sub?: string;
}) {
  return (
    <div className="bg-well flex min-w-0 flex-col gap-1 rounded-[10px] px-3.5 py-3">
      <span className={cn(KICKER, "text-text-subtle")}>{label}</span>
      <span className="text-text-strong text-[22px] leading-7 font-medium [overflow-wrap:anywhere] tabular-nums">
        {value}
      </span>
      {sub === undefined ? null : (
        <span className="text-text-subtle text-[12px] leading-4">{sub}</span>
      )}
    </div>
  );
}

const THUMB =
  "[&::-webkit-slider-thumb]:mt-[-6px] [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-text-strong [&::-webkit-slider-thumb]:shadow-[0_0_0_3px_var(--color-panel)] [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-text-strong [&::-moz-range-thumb]:shadow-[0_0_0_3px_var(--color-panel)]";

const TRACK =
  "[&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-(image:--pv-fill) [&::-moz-range-track]:h-1 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-(--pv-track) [&::-moz-range-progress]:h-1 [&::-moz-range-progress]:rounded-full [&::-moz-range-progress]:bg-context-tools";

const FOCUS =
  "focus-visible:outline-none [&:focus-visible::-webkit-slider-thumb]:shadow-[0_0_0_3px_var(--color-panel),0_0_0_5px_var(--color-starlight)] [&:focus-visible::-moz-range-thumb]:shadow-[0_0_0_3px_var(--color-panel),0_0_0_5px_var(--color-starlight)]";

/** `.pv-slider`: the label, its live value in mono on the right, a 4px track filled with the accent. */
export function PvSlider({
  label,
  value,
  min,
  max,
  step,
  shown,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly shown: string;
  readonly onChange: (value: number) => void;
}) {
  const fill = `${((value - min) / (max - min)) * 100}%`;

  const vars: CssVars = {
    "--pv-fill": `linear-gradient(to right, var(--color-context-tools) ${fill}, ${PV_TRACK} ${fill})`,
    "--pv-track": PV_TRACK,
  };

  return (
    <label className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2.5">
      <span className="text-text-default text-[13px] leading-[18px]">{label}</span>
      <output className="text-text-strong text-right font-mono text-[13px] leading-[18px] font-medium tabular-nums">
        {shown}
      </output>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.currentTarget.value))}
        style={vars}
        className={cn(
          "col-span-2 m-0 h-6 w-full cursor-pointer appearance-none bg-transparent",
          TRACK,
          THUMB,
          FOCUS
        )}
      />
    </label>
  );
}

/** `.pv-tabs`: a well track, the chosen tab raised with a strong hairline. */
export function PvTabs<T extends string>({
  label,
  tabs,
  value,
  onChange,
}: {
  readonly label: string;
  readonly tabs: readonly { readonly value: T; readonly label: string }[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="bg-well inline-flex flex-wrap gap-0.5 self-start rounded-[10px] p-[3px]"
    >
      {tabs.map((tab) => {
        const on = tab.value === value;

        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(tab.value)}
            style={on ? { boxShadow: `inset 0 0 0 1px ${PV_BORDER_STRONG}` } : undefined}
            className={cn(
              "h-[26px] cursor-pointer rounded-[7px] px-3 text-[12px] leading-4 transition-colors duration-100",
              on
                ? "bg-raised text-text-strong font-medium"
                : "text-text-subtle hover:text-text-default"
            )}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

/** `.pv-card`: a surface block. */
export function PvCard({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return <div className={cn("bg-well rounded-[10px] px-3.5 py-3", className)}>{children}</div>;
}

/** `.pv-button`: outlined on the surface; `primary` is filled text-strong. */
export function PvButton({
  children,
  primary = false,
  disabled = false,
  onClick,
}: {
  readonly children: ReactNode;
  readonly primary?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      style={primary ? undefined : { boxShadow: `inset 0 0 0 1px ${PV_BORDER_STRONG}` }}
      className={cn(
        "inline-flex h-7 cursor-pointer items-center rounded-[6px] px-3 text-[13px] leading-4 font-medium whitespace-nowrap disabled:cursor-default",
        primary
          ? "bg-text-strong text-panel disabled:opacity-40"
          : "bg-well text-text-default hover:text-text-strong disabled:text-text-subtle"
      )}
    >
      {children}
    </button>
  );
}

/** A chart's legend, its own row above the chart: 8px squares, 12/16. */
export function PvLegend({
  items,
}: {
  readonly items: readonly { readonly label: string; readonly color: string }[];
}) {
  return (
    <div className="text-text-subtle flex flex-wrap gap-x-3.5 gap-y-1 text-[12px] leading-4">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5">
          <span className="size-2 rounded-[2px]" style={{ background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  );
}

/** The element's content width, followed as it resizes. */
export function useWidth(ref: RefObject<HTMLElement | null>, fallback: number) {
  const [width, setWidth] = useState(fallback);

  useLayoutEffect(() => {
    const element = ref.current;

    if (element === null) return undefined;

    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry?.contentRect.width ?? fallback)
    );

    observer.observe(element);

    return () => observer.disconnect();
  }, [ref, fallback]);

  return width;
}

type Shared = {
  readonly values: Readonly<Record<string, number>>;
  readonly set: (key: string, value: number) => void;
};

const SharedContext = createContext<Shared>({ values: {}, set: () => undefined });

/** `pv.state`: a visualization's controls, shared by its inline card and its expanded view. */
export function SharedStateProvider({ children }: { readonly children: ReactNode }) {
  const [values, setValues] = useState<Readonly<Record<string, number>>>({});
  const set = (key: string, value: number) => setValues((all) => ({ ...all, [key]: value }));

  return <SharedContext.Provider value={{ values, set }}>{children}</SharedContext.Provider>;
}

export function useShared(key: string, initial: number) {
  const { values, set } = useContext(SharedContext);

  return [values[key] ?? initial, (value: number) => set(key, value)] as const;
}
