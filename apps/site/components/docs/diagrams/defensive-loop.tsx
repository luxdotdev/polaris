"use client";

/**
 * The defensive loop on one synthetic workspace: sweep, read, fix, verify on another model,
 * check exposure, and loop until no open vulnerability is High or above.
 */
import { cn, Kicker, type Severity, SeverityBadge } from "@polaris/ui";
import {
  InstrumentFigure,
  StepButtons,
  TaskGlyph,
  type TaskGlyphKind,
  TickMeter,
  useStepper,
  WellBody,
} from "./instrument";

type RecordId = "v1" | "v2" | "v3";

type RecordView = { readonly status: string; readonly line: string; readonly glyph: TaskGlyphKind };

type Step = {
  readonly name: string;
  readonly title: string;
  readonly text: string;
  readonly state: string;
  readonly focus: readonly RecordId[];
  readonly records: Readonly<Partial<Record<RecordId, RecordView>>>;
  /** Exposure's row for the step, when it has one. */
  readonly route?: string;
};

const RECORDS: readonly {
  readonly id: RecordId;
  readonly label: string;
  readonly title: string;
  readonly severity: Severity;
}[] = [
  { id: "v1", label: "V-1", title: "Label export skips the owner check", severity: "critical" },
  { id: "v2", label: "V-2", title: "Tracking page reads any parcel by id", severity: "high" },
  { id: "v3", label: "V-3", title: "Reset tokens never expire", severity: "medium" },
];

const open = (line: string): RecordView => ({ status: "open", line, glyph: "waiting" });

const waitingFix: RecordView = {
  status: "fix recorded",
  line: "waiting for another model",
  glyph: "review",
};

const fixed = (sweep: string): RecordView => ({
  status: "fixed",
  line: `${sweep} no longer finds it`,
  glyph: "accepted",
});

const found = {
  v1: open("S1 · proved · a failing test"),
  v2: open("S1 · reasoned"),
  v3: open("S1 · reasoned"),
};

const steps: readonly Step[] = [
  {
    name: "Sweep",
    title: "An agent sweeps the workspace",
    text: "You start a sweep from Vulnerabilities. An agent session on Claude Code with Opus 5.5 reads the code and records what it finds, with evidence. S1 finds three.",
    state: "S1 running",
    focus: ["v1", "v2", "v3"],
    records: found,
  },
  {
    name: "Read",
    title: "Vulnerabilities ranks what it found",
    text: "Each record keeps its severity and its evidence. Proved means a reproduction or a failing test; reasoned means the code shows it. The list ranks by severity, then evidence.",
    state: "3 open",
    focus: [],
    records: found,
  },
  {
    name: "Fix",
    title: "An agent session fixes the top two",
    text: "You ask an agent session on Claude Code with Opus 5.5 to fix V-1 and V-2. It records each fix with its harness and model. Neither is Fixed yet: a fix needs a later sweep on another harness or model to confirm it.",
    state: "2 fixes recorded",
    focus: ["v1", "v2"],
    records: { v1: waitingFix, v2: waitingFix, v3: found.v3 },
  },
  {
    name: "Verify",
    title: "A sweep on another model checks the fix",
    text: "S2 runs on Codex with GPT-6.1-Sol, a different harness from the fix. It no longer finds V-1, so V-1 is Fixed. It still finds V-2: the fix missed one path.",
    state: "S2 finished",
    focus: ["v1", "v2"],
    records: { v1: fixed("S2"), v2: open("S2 still finds it"), v3: found.v3 },
  },
  {
    name: "Exposure",
    title: "Exposure shows what anyone can reach",
    text: "Exposure maps the routes of each service and probes them without signing in. The tracking route answers 200 to a probe, and its row carries V-2's High badge.",
    state: "1 route differs",
    focus: ["v2"],
    records: { v1: fixed("S2"), v2: open("reachable without signing in"), v3: found.v3 },
    route: "GET /track/:parcel · probe: 200 without signing in",
  },
  {
    name: "Loop",
    title: "A loop fixes until clean",
    text: "A constellation loop runs fix and verify in rounds until no open vulnerability is High or above, or until its cap. In round 2, S3 confirms the V-2 fix. Medium V-3 is below the bound, so the loop exits and V-3 waits for you.",
    state: "loop exited · round 2 of 3",
    focus: ["v2"],
    records: { v1: fixed("S2"), v2: fixed("S3"), v3: found.v3 },
  },
];

function Records({ step }: { readonly step: Step }) {
  return (
    <ul className="flex flex-col p-2">
      {RECORDS.map((r) => {
        const view = step.records[r.id];
        const on = step.focus.includes(r.id);

        if (view === undefined) return null;

        return (
          <li
            key={r.id}
            className={cn(
              "flex items-start gap-3 rounded-[8px] px-2 py-2 transition-colors duration-200",
              on && "bg-fill-selected"
            )}
          >
            <span className="flex w-[78px] shrink-0 pt-px">
              <SeverityBadge severity={r.severity} />
            </span>
            <span className="flex min-w-0 flex-1 items-start gap-2">
              <TaskGlyph glyph={view.glyph} />
              <span className="flex min-w-0 flex-col">
                <span className={cn("text-body", on ? "text-text-strong" : "text-text-default")}>
                  <span className="text-text-subtle font-mono text-[12px]">{r.label}</span>{" "}
                  {r.title}
                </span>
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <Kicker>{view.status}</Kicker>
                  <span className="text-caption text-text-subtle">{view.line}</span>
                </span>
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** The defensive loop, stepped from the first sweep to a clean exit. ← and → step. */
export function DefensiveLoop() {
  const { index, last, go, onKeyDown } = useStepper(steps.length);
  // SAFETY: useStepper clamps index to the steps' range.
  const step = steps[index] as Step;
  const fixedCount = Object.values(step.records).filter((r) => r.status === "fixed").length;

  return (
    <section
      aria-roledescription="stepper"
      aria-label="The defensive loop. Use the left and right arrow keys to step."
      onKeyDown={onKeyDown}
    >
      <InstrumentFigure
        label="The defensive loop: sweep, read, fix, verify, exposure, loop"
        header={{ title: "parcelbox · vulnerabilities", state: step.state }}
        wells={[
          <div key="records">
            <Records step={step} />
            {step.route === undefined ? null : (
              <p className="border-hairline text-caption text-text-default mx-2 mb-2 border-t px-2 pt-2 font-mono">
                {step.route}
              </p>
            )}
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
            <div aria-live="polite" className="flex flex-col gap-1 pt-1">
              <p className="text-label text-text-strong">{step.title}</p>
              <p className="text-body text-text-default">{step.text}</p>
            </div>
          </WellBody>,
        ]}
        footer={{
          status: `${fixedCount} fixed · ${RECORDS.length - fixedCount} open`,
          action: <StepButtons index={index} last={last} go={go} />,
        }}
      />
    </section>
  );
}
