"use client";

import { Button, cn, Kicker } from "@polaris/ui";
import { type KeyboardEvent, useState } from "react";
import {
  ConstellationMark,
  InstrumentFigure,
  RAIL_LINE,
  TaskGlyph,
  type TaskGlyphKind,
  TickMeter,
  WellBody,
} from "./instrument";

type TaskId = "a" | "b" | "c" | "gate";

type TaskView = { readonly glyph: TaskGlyphKind; readonly state: string; readonly line: string };

type Step = {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  /** The row the step is about; null when it is about the lead. */
  readonly focus: TaskId | null;
  readonly lead: string;
  readonly tasks: Readonly<Record<TaskId, TaskView>>;
};

const rows: readonly {
  readonly id: TaskId;
  readonly label: string;
  readonly title: string;
  readonly depth: 0 | 1;
}[] = [
  { id: "a", label: "A1", title: "Schema migration", depth: 0 },
  { id: "b", label: "B1", title: "API endpoints", depth: 1 },
  { id: "c", label: "B2", title: "Settings UI", depth: 1 },
  { id: "gate", label: "G1", title: "Ship", depth: 0 },
];

const waits: TaskView = { glyph: "future", state: "waiting", line: "waits on A1" };

const done: TaskView = { glyph: "accepted", state: "done", line: "merged into the lead branch" };

const gate = (n: number): TaskView => ({
  glyph: "gate",
  state: "gate",
  line: `${n} of 2 inputs accepted`,
});

const working = (attempt: number): TaskView => ({
  glyph: "working",
  state: "working",
  line: `worker · attempt ${attempt}`,
});

const steps: readonly Step[] = [
  {
    name: "Plan",
    title: "The lead plans the tasks",
    text: "You describe the change to an agent session. It becomes the lead and splits the work into tasks. Only A1 is ready, because it waits on nothing.",
    focus: null,
    lead: "planning",
    tasks: {
      a: { glyph: "waiting", state: "ready", line: "waits on nothing" },
      b: waits,
      c: waits,
      gate: gate(0),
    },
  },
  {
    name: "Dispatch",
    title: "The lead dispatches the ready task",
    text: "Polaris starts a worker for A1 in its own worktree, on a branch made from the lead branch. Workers do not appear in your sidebar. You reach them through the lead.",
    focus: "a",
    lead: "1 worker",
    tasks: { a: working(1), b: waits, c: waits, gate: gate(0) },
  },
  {
    name: "Claim",
    title: "The worker claims that its task is done",
    text: "The worker sends a claim: its branch, the checks it ran, and what is not done. A claim is a report, not an acceptance. A1 stays in review until the lead or you accept it.",
    focus: "a",
    lead: "reviewing",
    tasks: {
      a: { glyph: "review", state: "in review", line: "claim · 3 checks · nothing left" },
      b: waits,
      c: waits,
      gate: gate(0),
    },
  },
  {
    name: "Accept",
    title: "The lead accepts the claim",
    text: "Polaris merges the claimed commit into the lead branch. B1 and B2 waited on A1, so both are ready now, and the lead dispatches them at the same time.",
    focus: "a",
    lead: "2 workers",
    tasks: { a: done, b: working(1), c: working(1), gate: gate(1) },
  },
  {
    name: "Send back",
    title: "A claim goes back",
    text: "The lead finds a problem in B1 and sends the claim back with a reason. Nothing from attempt 1 merges. B1 starts attempt 2, and the worker continues from the reason.",
    focus: "b",
    lead: "reviewing",
    tasks: {
      a: done,
      b: working(2),
      c: { glyph: "review", state: "in review", line: "claim · 5 checks" },
      gate: gate(1),
    },
  },
  {
    name: "Gate",
    title: "The gate opens",
    text: "A gate does no work of its own. When every task it depends on is accepted, it opens, and the lead runs the final checks on the lead branch. The constellation is complete.",
    focus: "gate",
    lead: "complete",
    tasks: {
      a: done,
      b: done,
      c: done,
      gate: { glyph: "gate-accepted", state: "open", line: "checks pass on the lead branch" },
    },
  },
];

const TRUNK = 10;

const BRANCH = 26;

/** The rail column: the trunk, an elbow for a child row, and the row's glyph on it. */
function Rail({
  depth,
  first,
  last,
  glyph,
}: {
  readonly depth: 0 | 1;
  readonly first: boolean;
  readonly last: boolean;
  readonly glyph: TaskGlyphKind;
}) {
  const x = depth === 0 ? TRUNK : BRANCH;

  return (
    <span className="relative w-9 shrink-0 self-stretch" aria-hidden="true">
      <svg className="absolute inset-0 size-full overflow-visible">
        <line
          x1={TRUNK}
          x2={TRUNK}
          y1={first ? "50%" : "0"}
          y2={last ? "50%" : "100%"}
          style={{ stroke: RAIL_LINE }}
        />
        {depth === 1 ? (
          <line x1={TRUNK} x2={BRANCH} y1="50%" y2="50%" style={{ stroke: RAIL_LINE }} />
        ) : null}
      </svg>
      <span
        className="bg-well absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full p-0.5"
        style={{ left: x }}
      >
        <TaskGlyph glyph={glyph} />
      </span>
    </span>
  );
}

function TaskRows({ step }: { readonly step: Step }) {
  return (
    <ul className="flex flex-col p-2">
      {rows.map((row, i) => {
        const view = step.tasks[row.id];
        const on = step.focus === row.id;

        return (
          <li
            key={row.id}
            className={cn(
              "flex min-h-12 items-center gap-2 rounded-[8px] pr-3 transition-colors duration-200",
              on && "bg-fill-selected"
            )}
          >
            <Rail
              depth={row.depth}
              first={i === 0}
              last={i === rows.length - 1}
              glyph={view.glyph}
            />
            <span
              className={cn(
                "w-7 shrink-0 font-mono text-[12px] leading-4",
                on ? "text-text-strong" : "text-text-subtle"
              )}
            >
              {row.label}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span
                className={cn(
                  "text-body",
                  on ? "text-text-strong font-medium" : "text-text-default"
                )}
              >
                {row.title}
              </span>
              <span className="text-caption text-text-subtle truncate">{view.line}</span>
            </span>
            <Kicker className="shrink-0">{view.state}</Kicker>
          </li>
        );
      })}
    </ul>
  );
}

/** A small constellation, stepped from plan to gate. ← and → step while the figure has focus. */
export function ConstellationRun() {
  const [index, setIndex] = useState(0);
  // SAFETY: go() clamps index to the steps' range.
  const step = steps[index] as Step;
  const last = steps.length - 1;
  const go = (next: number) => setIndex(Math.max(0, Math.min(last, next)));
  const accepted = Object.values(step.tasks).filter((t) => t.glyph === "accepted").length;

  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowRight") go(index + 1);

    if (event.key === "ArrowLeft") go(index - 1);
  };

  return (
    <section
      aria-roledescription="stepper"
      aria-label="Constellation walkthrough. Use the left and right arrow keys to step."
      onKeyDown={onKey}
    >
      <InstrumentFigure
        label="How a constellation runs, step by step"
        header={{
          mark: <ConstellationMark />,
          title: "Add billing settings",
          state: `lead · ${step.lead}`,
        }}
        wells={[
          <TaskRows key="rows" step={step} />,
          <WellBody key="text">
            <div className="flex items-center justify-between gap-3">
              <Kicker parts={[`step ${index + 1} of ${steps.length}`, step.name]} />
              <span className="text-caption text-text-subtle hidden md:inline">← → to step</span>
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
          </WellBody>,
        ]}
        footer={{
          status: `${accepted} of 3 accepted`,
          action: (
            <span className="flex gap-1.5">
              <Button
                size="sm"
                variant="ghost"
                disabled={index === 0}
                onClick={() => go(index - 1)}
              >
                Back
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => go(index === last ? 0 : index + 1)}
              >
                {index === last ? "Start again" : "Next step"}
              </Button>
            </span>
          ),
        }}
      />
    </section>
  );
}
