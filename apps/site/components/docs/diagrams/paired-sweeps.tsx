"use client";

import { cn, Kicker, type Severity, SeverityBadge } from "@polaris/ui";
import {
  ConstellationMark,
  InstrumentFigure,
  StepButtons,
  TaskGlyph,
  type TaskGlyphKind,
  TickMeter,
  useStepper,
  WellBody,
} from "./instrument";

type Seen = {
  readonly id: string;
  readonly severity: Severity;
  readonly title: string;
  /** Who found it, as this viewer is shown it. */
  readonly note: string;
};

type Viewer = {
  readonly name: string;
  readonly runner: string;
  readonly glyph: TaskGlyphKind;
  readonly state: string;
  readonly sees: readonly Seen[];
  /** How many records it can't see while the review runs. */
  readonly held: number;
};

type Step = {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  readonly viewers: readonly [Viewer, Viewer, Viewer];
};

const before: Seen = {
  id: "V-2",
  severity: "critical",
  title: "Shared links use ids anyone can guess",
  note: "from before the review",
};

const v8 = (severity: Severity, note: string): Seen => ({
  id: "V-8",
  severity,
  title: "Upload names reach the file path",
  note,
});

const v9 = (note: string): Seen => ({
  id: "V-9",
  severity: "medium",
  title: "Thumbnails skip the size limit",
  note,
});

const v10 = (note: string): Seen => ({
  id: "V-10",
  severity: "high",
  title: "Resize runs on any content type",
  note,
});

const pair = (
  name: string,
  runner: string,
  glyph: TaskGlyphKind,
  state: string,
  sees: readonly Seen[],
  held: number
): Viewer => ({ name, runner, glyph, state, sees, held });

const CLAUDE = "claude · claude-opus-5-5";

const CODEX = "codex · gpt-6.1";

const steps: readonly Step[] = [
  {
    name: "Plan",
    title: "The lead declares a review task with two pairs",
    text: "R1 names the scope and two pairs, each on its own harness and model. Polaris declares a worker task for each, R1-1 and R1-2, and starts each in its own worktree. Both see what the workspace held before the review.",
    viewers: [
      pair("R1-1", CLAUDE, "working", "sweeping", [before], 0),
      pair("R1-2", CODEX, "working", "sweeping", [before], 0),
      pair("You", "in the app", "waiting", "watching", [before], 0),
    ],
  },
  {
    name: "Sweep",
    title: "Each pair sweeps alone",
    text: "Both pairs find the same flaw. It is one record, V-8, credited to both, and each pair sees only its own credit and severity. What only the other pair found is hidden, as if it were never recorded. Only you see the running round's finds in Vulnerabilities; the lead waits for the round to settle.",
    viewers: [
      pair(
        "R1-1",
        CLAUDE,
        "working",
        "sweeping",
        [before, v8("high", "your find"), v9("your find")],
        1
      ),
      pair(
        "R1-2",
        CODEX,
        "working",
        "sweeping",
        [before, v8("critical", "your find"), v10("your find")],
        1
      ),
      pair(
        "You",
        "in the app",
        "waiting",
        "watching",
        [before, v8("critical", "found by both"), v9("found by R1-1"), v10("found by R1-2")],
        0
      ),
    ],
  },
  {
    name: "Claim",
    title: "One pair finishes first",
    text: "R1-1 finishes its sweep and claims, with no commits. The lead accepts it. R1-2 is still sweeping, so the review is still running, and R1-1 still can't see V-10. The lead's status says the agreement isn't final.",
    viewers: [
      pair(
        "R1-1",
        CLAUDE,
        "accepted",
        "accepted",
        [before, v8("high", "your find"), v9("your find")],
        1
      ),
      pair(
        "R1-2",
        CODEX,
        "working",
        "sweeping",
        [before, v8("critical", "your find"), v10("your find")],
        1
      ),
      pair(
        "You",
        "in the app",
        "waiting",
        "not final",
        [before, v8("critical", "found by both"), v9("found by R1-1"), v10("found by R1-2")],
        0
      ),
    ],
  },
  {
    name: "Compare",
    title: "The review settles, and the sweeps are compared",
    text: "The lead accepts R1-2. Every pair is accepted, so the hold lifts and everyone sees everything. Both found V-8 and disagree on its severity, so it shows the higher one. V-9 and V-10 were each found by one pair.",
    viewers: [
      pair(
        "R1-1",
        CLAUDE,
        "accepted",
        "accepted",
        [before, v8("critical", "found by both"), v9("found by R1-1"), v10("found by R1-2")],
        0
      ),
      pair(
        "R1-2",
        CODEX,
        "accepted",
        "accepted",
        [before, v8("critical", "found by both"), v9("found by R1-1"), v10("found by R1-2")],
        0
      ),
      pair(
        "You and the lead",
        "everything",
        "gate-accepted",
        "compared",
        [
          before,
          v8("critical", "both · High and Critical"),
          v9("found by R1-1"),
          v10("found by R1-2"),
        ],
        0
      ),
    ],
  },
];

function Column({ viewer }: { readonly viewer: Viewer }) {
  return (
    <section aria-label={`What ${viewer.name} sees`} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <TaskGlyph glyph={viewer.glyph} />
        <span className="text-body text-text-strong font-medium">{viewer.name}</span>
        <Kicker className="ml-auto">{viewer.state}</Kicker>
      </div>
      <span className="text-caption text-text-subtle font-mono break-all">{viewer.runner}</span>
      <ul className="flex flex-col gap-1.5">
        {viewer.sees.map((seen) => (
          <li key={seen.id} className="flex items-start gap-2">
            <span className="flex w-[78px] shrink-0">
              <SeverityBadge severity={seen.severity} />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="text-caption text-text-default">
                <span className="text-text-subtle font-mono">{seen.id}</span> {seen.title}
              </span>
              <span className="text-caption text-text-subtle">{seen.note}</span>
            </span>
          </li>
        ))}
        {viewer.held === 0 ? null : (
          <li className="text-caption text-text-subtle border-hairline rounded-[8px] border border-dashed px-2 py-1">
            {viewer.held} held until the review settles
          </li>
        )}
      </ul>
    </section>
  );
}

/** Paired sweeps in a constellation, stepped from plan to comparison. ← and → step. */
export function PairedSweeps() {
  const { index, last, go, onKeyDown } = useStepper(steps.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = steps[index] as Step;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="Paired sweeps walkthrough. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="Paired sweeps: what each pair can see, step by step"
        header={{
          mark: <ConstellationMark />,
          title: "R1 · Sweep the upload routes",
          state: "2 pairs",
        }}
        wells={[
          <div key="sees" className="@container">
            <div className="grid gap-4 p-4 @min-[40rem]:grid-cols-3">
              {step.viewers.map((viewer) => (
                <Column key={viewer.name} viewer={viewer} />
              ))}
            </div>
          </div>,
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
            <div aria-live="polite" className={cn("flex flex-col gap-1 pt-1")}>
              <p className="text-label text-text-strong">{step.title}</p>
              <p className="text-body text-text-default">{step.text}</p>
            </div>
          </WellBody>,
        ]}
        footer={{
          status: index === last ? "agreement · final" : "agreement · not final",
          action: <StepButtons index={index} last={last} go={go} />,
        }}
      />
    </section>
  );
}
