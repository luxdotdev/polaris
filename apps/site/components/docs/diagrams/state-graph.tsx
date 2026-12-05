"use client";

import { cn, Kicker } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { type Glyph, GlyphIcon } from "./glyphs";
import { InstrumentFigure, RAIL_LINE } from "./instrument";

export type GraphState = {
  readonly id: string;
  readonly label: string;
  readonly glyph: Glyph;
  /** What the state means and what you can do in it. */
  readonly detail: string;
  /** Needs You is the only state with an attention colour (rule/needs-you-is-loudest). */
  readonly attention?: boolean;
};

export type GraphTransition = {
  readonly from: string;
  readonly to: string;
  /** What moves the state, read as "Goes to <to> <when>". */
  readonly when: string;
};

const CHIP =
  "flex items-center gap-2 rounded-[8px] border px-2.5 py-1.5 text-[13px] leading-[18px] text-left transition-[border-color,background-color,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-starlight";

function Chip({
  state,
  on,
  onPick,
}: {
  readonly state: GraphState;
  readonly on: boolean;
  readonly onPick: (id: string) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onPick(state.id)}
      className={cn(
        CHIP,
        on
          ? "border-starlight bg-raised-control text-text-strong font-medium shadow-[0_0_0_3px_color-mix(in_oklab,var(--color-starlight)_18%,transparent)]"
          : "border-hairline bg-raised-control text-text-default hover:bg-fill-hover",
        state.attention && !on && "text-needs-you-text"
      )}
    >
      <GlyphIcon glyph={state.glyph} />
      <span className="whitespace-nowrap">{state.label}</span>
    </button>
  );
}

/** One side of the chosen state: its neighbours, behind a dashed rule that faces the centre. */
function Column({
  title,
  side,
  children,
}: {
  readonly title: string;
  readonly side: "in" | "out";
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Kicker>{title}</Kicker>
      <ul
        className={cn(
          "flex flex-col gap-2 border-dashed",
          side === "in"
            ? "@min-[600px]:border-r @min-[600px]:pr-4"
            : "@min-[600px]:border-l @min-[600px]:pl-4"
        )}
        style={{ borderColor: RAIL_LINE }}
      >
        {children}
      </ul>
    </div>
  );
}

/**
 * A state machine read one state at a time: where it comes from, what it means, and where it goes
 * next. Choosing any state recentres the figure on it.
 */
export function StateGraph({
  label,
  states,
  transitions,
  initial,
  hint,
}: {
  readonly label: string;
  readonly states: readonly GraphState[];
  readonly transitions: readonly GraphTransition[];
  readonly initial: string;
  readonly hint: string;
}) {
  const [selected, setSelected] = useState(initial);
  const byId = new Map(states.map((state) => [state.id, state]));
  // SAFETY: every figure passes at least one state.
  const current = (byId.get(selected) ?? states[0]) as GraphState;
  const outgoing = transitions.filter((t) => t.from === current.id);
  const sources = [...new Set(transitions.filter((t) => t.to === current.id).map((t) => t.from))];

  const neighbour = (id: string, key: string, when?: string) => {
    const state = byId.get(id);

    return state ? (
      <li key={key} className="flex flex-col items-start gap-1">
        <Chip state={state} on={false} onPick={setSelected} />
        {when === undefined ? null : (
          <span className="text-caption text-text-subtle pl-1">{when}</span>
        )}
      </li>
    ) : null;
  };

  return (
    <InstrumentFigure
      label={label}
      header={{ title: label, state: `${states.length} states` }}
      wells={[
        <div key="picker" className="flex flex-wrap gap-1.5 p-3">
          {states.map((state) => (
            <Chip key={state.id} state={state} on={state.id === current.id} onPick={setSelected} />
          ))}
        </div>,
        <div key="focus" className="@container">
          <div className="grid gap-5 p-4 @min-[600px]:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.3fr)] @min-[600px]:items-center @min-[600px]:gap-4">
            <Column title="Comes from" side="in">
              {sources.length > 0 ? (
                sources.map((id) => neighbour(id, id))
              ) : (
                <li className="text-caption text-text-subtle">Nothing: it is where things begin</li>
              )}
            </Column>
            <div
              aria-live="polite"
              className="border-hairline bg-raised flex flex-col gap-1.5 rounded-[10px] border p-3.5"
            >
              <p
                className={cn(
                  "text-label flex items-center gap-2",
                  current.attention ? "text-needs-you-text" : "text-text-strong"
                )}
              >
                <GlyphIcon glyph={current.glyph} />
                {current.label}
              </p>
              <p className="text-body text-text-default">{current.detail}</p>
            </div>
            <Column title="Goes to" side="out">
              {outgoing.length > 0 ? (
                outgoing.map((t) => neighbour(t.to, `${t.to}-${t.when}`, t.when))
              ) : (
                <li className="text-caption text-text-subtle">Nothing: it is the end</li>
              )}
            </Column>
          </div>
        </div>,
      ]}
      footer={{ status: hint }}
    />
  );
}
