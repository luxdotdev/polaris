"use client";

import { Button, cn, type CssVars, hueVar, Kicker, reducedMotion } from "@polaris/ui";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { InstrumentFigure } from "./instrument";

type Key = "conversation" | "tools" | "mcp" | "skills" | "memory" | "system" | "free" | "reserve";

type Category = { readonly key: Key; readonly short: string; readonly tokens: number };

const WINDOW = 1_000_000;

/** The app's cell size for a 1M window: 5k tokens, 200 cells (cellTokensFor in model/context.ts). */
const CELL = 5_000;

const CELLS = WINDOW / CELL;

const RESERVE = 33_000;

const BEFORE = 556_000;

const AFTER = 10_000;

const TURN = 31;

const fixed: readonly Category[] = [
  { key: "system", short: "System", tokens: 6_000 },
  { key: "tools", short: "Tools", tokens: 12_000 },
  { key: "mcp", short: "MCP", tokens: 9_000 },
  { key: "skills", short: "Skills", tokens: 3_000 },
  { key: "memory", short: "Memory", tokens: 2_000 },
];

const fixedTotal = fixed.reduce((n, c) => n + c.tokens, 0);

const LEGEND: readonly Key[] = [
  "conversation",
  "tools",
  "mcp",
  "skills",
  "memory",
  "system",
  "free",
  "reserve",
];

/** Window order, as the app fills the waffle: system first, the conversation last, then free and the reserve. */
function categories(conversation: number): readonly Category[] {
  const free = WINDOW - fixedTotal - conversation - RESERVE;

  return [
    ...fixed,
    { key: "conversation", short: "Conversation", tokens: conversation },
    { key: "free", short: "Free", tokens: free },
    { key: "reserve", short: "Auto-compact", tokens: RESERVE },
  ];
}

function cellsOf(inWindow: readonly Category[]): readonly Key[] {
  const cells: Key[] = [];
  let running = 0;

  for (const c of inWindow) {
    running += c.tokens;
    const until = Math.min(CELLS, Math.round(running / CELL));

    while (cells.length < until) cells.push(c.key);
  }

  while (cells.length < CELLS) cells.push("reserve");

  return cells;
}

const COLOUR: Partial<Record<Key, string>> = {
  conversation: "var(--hue)",
  system: "var(--color-context-system)",
  tools: "var(--color-context-tools)",
  mcp: "var(--color-context-mcp)",
  skills: "var(--color-context-skills)",
  memory: "var(--color-context-memory)",
};

/** A cell or swatch: free as a faint track, the reserve outlined, a category in its colour. */
interface Swatch {
  readonly className?: string;
  readonly style?: CSSProperties;
}

function swatch(key: Key, dim: boolean): Swatch {
  if (key === "free") return { className: cn("bg-fill-selected", dim && "opacity-50") };

  if (key === "reserve") return { className: "shadow-[inset_0_0_0_1px_var(--color-text-faint)]" };
  const colour = COLOUR[key] ?? "var(--color-text-subtle)";

  return {
    style: { backgroundColor: dim ? `color-mix(in srgb, ${colour} 35%, transparent)` : colour },
  };
}

/** As the app's formatTokens: "588k", "1M". */
const tokens = (n: number) => {
  if (n < 1000) return `${n}`;

  return n < 1_000_000
    ? `${Math.round(n / 1000)}k`
    : `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
};

const rowTokens = (n: number) => (n < 100_000 ? `${(n / 1000).toFixed(1)}k` : tokens(n));

const share = (n: number) => {
  const p = (n / WINDOW) * 100;

  return n > 0 && p < 0.5 ? "<1%" : `${Math.round(p)}%`;
};

const ease = (t: number) => 1 - (1 - t) ** 3;

const COMPACT_MS = 900;

/** The conversation's tokens; `run` eases them from BEFORE to AFTER, then calls `onDone`. */
function useCompaction(onDone: () => void) {
  const [value, setValue] = useState(BEFORE);
  const frame = useRef(0);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const run = () => {
    if (reducedMotion()) {
      setValue(AFTER);
      onDone();

      return;
    }

    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / COMPACT_MS);

      setValue(Math.round(BEFORE + (AFTER - BEFORE) * ease(t)));

      if (t < 1) frame.current = requestAnimationFrame(tick);
      else onDone();
    };

    frame.current = requestAnimationFrame(tick);
  };

  return { value, run, reset: () => setValue(BEFORE) };
}

function Waffle({ cells, focus }: { readonly cells: readonly Key[]; readonly focus: Key | null }) {
  return (
    <div
      aria-hidden="true"
      className="grid w-full max-w-[348px] shrink-0 grid-cols-[repeat(25,minmax(0,1fr))] gap-0.5"
    >
      {cells.map((key, i) => {
        const look = swatch(key, focus !== null && focus !== key);

        // Cells are positional: one 5k cell each, in window order.
        return <span key={i} className={cn("aspect-square", look.className)} style={look.style} />;
      })}
    </div>
  );
}

function Legend({
  rows,
  focus,
  onFocus,
}: {
  readonly rows: readonly Category[];
  readonly focus: Key | null;
  readonly onFocus: (key: Key | null) => void;
}) {
  return (
    <ul className="grid min-w-0 flex-1 grid-cols-1 gap-x-4 gap-y-[3px] @min-[460px]:grid-cols-2 @min-[640px]:grid-cols-1">
      {rows.map((row) => {
        const look = swatch(row.key, false);
        const on = focus === row.key;

        return (
          <li
            key={row.key}
            onPointerEnter={() => onFocus(row.key)}
            onPointerLeave={() => onFocus(null)}
            className={cn(
              "flex h-5 min-w-0 items-center gap-1.5 rounded-[2px]",
              on && "bg-fill-hover"
            )}
          >
            <span className={cn("size-2 shrink-0", look.className)} style={look.style} />
            <Kicker
              className={cn("min-w-0 flex-1 truncate tracking-[0.04em]", on && "text-text-strong")}
            >
              {row.short}
            </Kicker>
            <span
              className={cn(
                "text-caption tabular shrink-0",
                on ? "text-text-strong" : "text-text-default"
              )}
            >
              {rowTokens(row.tokens)}
            </span>
            <span className="text-text-subtle tabular w-7 shrink-0 text-right font-mono text-[10px] leading-[14px]">
              {share(row.tokens)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function CompactGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      aria-hidden="true"
      className="text-text-subtle shrink-0"
    >
      <path
        d="M3 2.5h8M3 11.5h8M7 4v2.5M5.5 5L7 6.5L8.5 5M7 10V7.5M5.5 9L7 7.5L8.5 9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

type Phase = "full" | "compacting" | "compacted";

/** The context card: what fills a 1M window, and what Compact now does to it. */
export function ContextWindow() {
  const [phase, setPhase] = useState<Phase>("full");
  const [focus, setFocus] = useState<Key | null>(null);
  const compaction = useCompaction(() => setPhase("compacted"));
  const conversation = compaction.value;

  const inWindow = categories(conversation);
  const used = fixedTotal + conversation;
  const byKey = new Map(inWindow.map((c) => [c.key, c]));
  const rows = LEGEND.flatMap((k) => byKey.get(k) ?? []);
  const hue: CssVars = { "--hue": hueVar("claude") };

  const reset = () => {
    compaction.reset();
    setPhase("full");
  };

  return (
    <div style={hue}>
      <InstrumentFigure
        label="The context card: what fills the context window, and what Compact now does"
        header={{ title: "Context", state: phase === "compacting" ? "compacting" : undefined }}
        wells={[
          <div key="usage" className="@container flex flex-col gap-3.5 px-[18px] py-3.5">
            <div className="flex min-w-0 flex-col gap-1">
              <Kicker>Context used</Kicker>
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-text-strong tabular text-[34px] leading-10 tracking-[-0.02em]">
                  {tokens(used)}
                </span>
                <span className="text-body text-text-subtle">/ {tokens(WINDOW)} tokens</span>
              </div>
              <Kicker>
                {share(used)} full · Opus 5.5
                <br />
                as of turn {TURN}
              </Kicker>
            </div>
            <div className="flex flex-col gap-3.5 @min-[640px]:flex-row @min-[640px]:items-start @min-[640px]:gap-6">
              <Waffle cells={cellsOf(inWindow)} focus={focus} />
              <Legend rows={rows} focus={focus} onFocus={setFocus} />
            </div>
            <div aria-live="polite" className="flex min-h-5 items-center gap-1.5">
              {phase === "compacted" ? (
                <>
                  <CompactGlyph />
                  <span className="text-caption text-text-default min-w-0 flex-1">
                    Compacted at turn {TURN} · {tokens(BEFORE + fixedTotal)} →{" "}
                    {tokens(AFTER + fixedTotal)}
                  </span>
                  <span className="text-caption text-text-subtle shrink-0">just now</span>
                </>
              ) : (
                <span className="text-caption text-text-subtle">
                  {phase === "compacting"
                    ? "Summarising earlier turns…"
                    : "Point at a row to light its cells."}
                </span>
              )}
            </div>
          </div>,
        ]}
        footer={{
          status: `Claude Code · turn ${TURN}`,
          action:
            phase === "compacted" ? (
              <Button size="sm" variant="ghost" className="rounded-full" onClick={reset}>
                Start again
              </Button>
            ) : (
              <Button
                size="sm"
                className="rounded-full"
                disabled={phase === "compacting"}
                onClick={() => {
                  setPhase("compacting");
                  compaction.run();
                }}
              >
                Compact now
              </Button>
            ),
        }}
      />
    </div>
  );
}
