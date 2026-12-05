"use client";

/**
 * A Loop stepped Round by Round, drawn as the Constellation rail draws it (DESIGN.md,
 * Constellation → Loops): the Round stepper, the exit condition, the reading and round tags.
 */
import { cn, Kicker, type Severity, SEVERITY_LABELS, SeverityGlyph } from "@polaris/ui";
import {
  InstrumentFigure,
  RAIL_LINE,
  StepButtons,
  TaskGlyph,
  type TaskGlyphKind,
  TickMeter,
  useStepper,
  WellBody,
} from "./instrument";

type Pip = "run" | "shown" | "left" | "skipped";

type Row = {
  readonly id: string;
  readonly title: string;
  readonly glyph: TaskGlyphKind;
  readonly state: string;
  /** The fix Task's Round, shown as its tag. */
  readonly round?: number;
};

type Reading =
  | { readonly kind: "none" }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "open"; readonly counts: readonly (readonly [Severity, number])[] };

type Step = {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  readonly round: number;
  readonly pips: readonly Pip[];
  readonly met: boolean;
  readonly reading: Reading;
  readonly aside: string;
  readonly loopState: string;
  readonly rows: readonly Row[];
};

const CAP = 4;

const sweep = (glyph: TaskGlyphKind, state: string): Row => ({
  id: "S1",
  title: "Sweep parcelbox/api",
  glyph,
  state,
});

const fix = (id: string, title: string, round: number, glyph: TaskGlyphKind, state: string) => ({
  id,
  title,
  round,
  glyph,
  state,
});

const doneFixes1 = [
  fix("F1", "Check the token on /upload", 1, "accepted", "done"),
  fix("F2", "Escape label names", 1, "accepted", "done"),
  fix("F3", "Limit the import size", 1, "accepted", "done"),
];

const steps: readonly Step[] = [
  {
    name: "Round 1",
    title: "The loop starts its first round",
    text: "The lead mapped L1 as a loop over S1, with a cap of 4 rounds. The exit condition is a count: no open vulnerability at High or above. A worker starts S1 and sweeps the API.",
    round: 1,
    pips: ["shown", "left", "left", "left"],
    met: false,
    reading: { kind: "none" },
    aside: "",
    loopState: "1 working",
    rows: [sweep("working", "working")],
  },
  {
    name: "Fix tasks",
    title: "The lead maps this round's fix tasks",
    text: "S1 records three vulnerabilities and claims. Before it accepts the claim, the lead maps F1, F2 and F3 under the loop. A task mapped inside a running loop is a fix task: it carries a round tag and belongs to that round only.",
    round: 1,
    pips: ["shown", "left", "left", "left"],
    met: false,
    reading: { kind: "none" },
    aside: "",
    loopState: "3 working",
    rows: [
      sweep("review", "in review"),
      fix("F1", "Check the token on /upload", 1, "working", "working"),
      fix("F2", "Escape label names", 1, "working", "working"),
      fix("F3", "Limit the import size", 1, "working", "working"),
    ],
  },
  {
    name: "Reading",
    title: "The daemon reads the exit condition",
    text: "When every task in the round is accepted, the round is complete. The daemon counts the open vulnerabilities itself. The fixes are merged, but no later sweep has confirmed them, so all three still count as open. The condition does not hold.",
    round: 1,
    pips: ["shown", "left", "left", "left"],
    met: false,
    reading: {
      kind: "open",
      counts: [
        ["critical", 1],
        ["high", 2],
      ],
    },
    aside: "checked after F3",
    loopState: "4 of 4 done",
    rows: [sweep("accepted", "done"), ...doneFixes1],
  },
  {
    name: "Round 2",
    title: "The next round runs the same tasks again",
    text: "The cap allows another round, so round 2 starts. S1 is ready again and gets a new attempt. F1 to F3 belonged to round 1, so their acceptance stands. The graph does not change: a round gives tasks new attempts, it never adds an edge.",
    round: 2,
    pips: ["run", "shown", "left", "left"],
    met: false,
    reading: {
      kind: "open",
      counts: [
        ["critical", 1],
        ["high", 2],
      ],
    },
    aside: "checked after F3",
    loopState: "1 working",
    rows: [sweep("working", "working · attempt 2"), ...doneFixes1],
  },
  {
    name: "Round 2 fix",
    title: "One fix needs another try",
    text: "The second sweep confirms F1 and F2, and finds that the import limit can still be bypassed. The lead maps F4 in round 2. After F4 is accepted, the daemon reads again: one High is still open, because no sweep has confirmed F4 yet.",
    round: 2,
    pips: ["run", "shown", "left", "left"],
    met: false,
    reading: { kind: "open", counts: [["high", 1]] },
    aside: "checked after F4",
    loopState: "5 of 5 done",
    rows: [
      sweep("accepted", "done"),
      ...doneFixes1,
      fix("F4", "Limit nested archives", 2, "accepted", "done"),
    ],
  },
  {
    name: "Exit",
    title: "The exit condition holds",
    text: "In round 3, S1 confirms F4 and finds nothing new at High or above. The count reaches its bound, so the loop exits after round 3. The chip shows a check mark, and round 4 is not needed. A gate behind the loop can open now.",
    round: 3,
    pips: ["run", "run", "shown", "skipped"],
    met: true,
    reading: { kind: "text", text: "none open" },
    aside: "round 4 not needed · 16:28",
    loopState: "done in round 3",
    rows: [
      sweep("accepted", "done"),
      ...doneFixes1,
      fix("F4", "Limit nested archives", 2, "accepted", "done"),
    ],
  },
];

/** The loop glyph: an arc with its arrowhead, as the rail draws it. */
function LoopGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden
      className="text-text-subtle shrink-0"
    >
      <path d="M9.6 4.2 A4 4 0 1 0 10 7" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.2 1.6 V4.6 H7.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

const PIP: Readonly<Record<Pip, string>> = {
  run: "bg-text-subtle",
  shown: "bg-text-strong",
  left: "border border-text-faint",
  skipped: "border border-dashed border-text-faint",
};

/** "Round 3 of 4 ●●●○": the stepper as the rail draws it, without its arrows. */
function Stepper({ step }: { readonly step: Step }) {
  return (
    <span className="border-hairline flex h-[22px] shrink-0 items-center gap-1.5 rounded-[6px] border px-2">
      <span className="text-caption text-text-strong tabular font-medium whitespace-nowrap">
        Round {step.round} of {CAP}
      </span>
      <span className="flex items-center gap-[3px]" aria-hidden="true">
        {step.pips.map((pip, n) => (
          <span key={n} className={cn("box-border size-1.5 rounded-full", PIP[pip])} />
        ))}
      </span>
    </span>
  );
}

function Condition({ met }: { readonly met: boolean }) {
  return (
    <span className="border-hairline text-caption text-text-default flex min-h-[22px] items-center gap-[5px] rounded-[6px] border px-[7px]">
      {met ? (
        <span className="text-accepted-text" aria-label="met">
          ✓
        </span>
      ) : null}
      <span>{met ? "" : "until "}no open vulnerability ≥ High</span>
    </span>
  );
}

function ReadingLine({ reading }: { readonly reading: Reading }) {
  if (reading.kind === "none")
    return <span className="text-caption text-text-faint">checked after each round</span>;

  if (reading.kind === "text")
    return <span className="text-caption text-text-subtle">{reading.text}</span>;

  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="text-caption text-text-subtle">open</span>
      {reading.counts.map(([severity, count]) => (
        <span
          key={severity}
          className="text-caption tabular inline-flex h-5 items-center gap-[5px] rounded-[6px] px-1.5 font-medium"
          style={{
            color: `var(--color-severity-${severity}-text)`,
            backgroundColor: `var(--color-severity-${severity}-fill)`,
          }}
        >
          <SeverityGlyph severity={severity} tone="text" />
          {count} {SEVERITY_LABELS[severity]}
        </span>
      ))}
    </span>
  );
}

/** The Loop's header row, then its tasks in a faint well with the return line beside them. */
function LoopRail({ step }: { readonly step: Step }) {
  return (
    <div className="flex flex-col gap-1 p-3">
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1">
        <TaskGlyph
          glyph={
            step.met
              ? "accepted"
              : step.rows.some((r) => r.glyph === "working")
                ? "working"
                : "review"
          }
        />
        <span className="text-text-subtle w-6 font-mono text-[12px]">L1</span>
        <span className="text-body text-text-strong flex min-w-0 flex-1 items-center gap-1.5">
          <LoopGlyph />
          Security fixes
        </span>
        <Kicker className={cn("shrink-0", step.met && "text-accepted-text")}>
          {step.loopState}
        </Kicker>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-[52px]">
        <Stepper step={step} />
        <Condition met={step.met} />
      </div>
      <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 pl-[52px]">
        <ReadingLine reading={step.reading} />
        {step.aside === "" ? null : (
          <span className="text-caption text-text-subtle">{step.aside}</span>
        )}
      </div>
      <div className="relative mt-1 ml-2">
        <span
          aria-hidden="true"
          className="border-hairline absolute inset-0 rounded-[8px] border"
          style={{
            backgroundColor: "color-mix(in oklab, var(--color-text-strong) 2%, transparent)",
          }}
        />
        <span
          aria-hidden="true"
          className="absolute top-3.5 bottom-3.5 left-1.5 w-2 rounded-l-[6px] border-y-[1.5px] border-l-[1.5px]"
          style={{ borderColor: RAIL_LINE }}
        />
        <ul className="relative flex flex-col py-1 pr-2 pl-5">
          {step.rows.map((row) => (
            <li key={row.id} className="flex min-h-9 items-center gap-2 py-1">
              <TaskGlyph glyph={row.glyph} />
              <span className="text-text-subtle w-6 shrink-0 font-mono text-[12px]">{row.id}</span>
              <span className="text-body text-text-default min-w-0 flex-1">{row.title}</span>
              {row.round === undefined ? null : (
                <span className="border-hairline text-text-subtle flex h-4 shrink-0 items-center rounded-[4px] border px-1 text-[11px] whitespace-nowrap">
                  round {row.round}
                </span>
              )}
              <Kicker className="shrink-0">{row.state}</Kicker>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** A loop run, stepped Round by Round. ← and → step while the figure has focus. */
export function LoopRun() {
  const { index, last, go, onKeyDown } = useStepper(steps.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = steps[index] as Step;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="A loop run, round by round. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="A loop run, round by round"
        className="@container"
        header={{
          mark: <LoopGlyph />,
          title: "Harden the upload API",
          state: `round ${step.round} of ${CAP}`,
        }}
        wells={[
          <LoopRail key="rail" step={step} />,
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
          status: step.met ? "exited after round 3" : "running",
          action: <StepButtons index={index} last={last} go={go} />,
        }}
      />
    </section>
  );
}
