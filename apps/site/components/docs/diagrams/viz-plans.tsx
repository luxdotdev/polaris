"use client";

import { cn } from "@polaris/ui";
import {
  KICKER,
  PV_BORDER_STRONG,
  PvBody,
  PvButton,
  PvCard,
  type PvMode,
  PvSlider,
  PvStat,
  PvStats,
  useShared,
} from "./viz-kit";

const duration = (seconds: number) => {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);

  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
};

type Option = {
  readonly name: string;
  readonly lock: (rows: number) => string;
  readonly total: (rows: number) => string;
  readonly rollback: string;
  readonly recommended?: boolean;
};

/** Rows per second: a locked ALTER rewrites at 250k, a copy at 500k, a throttled backfill at 100k. */
const OPTIONS: readonly Option[] = [
  {
    name: "Expand and contract",
    lock: () => "none",
    total: (rows) => `${duration(rows / 100_000)} + 2 deploys`,
    rollback: "at any step",
    recommended: true,
  },
  {
    name: "Copy and swap",
    lock: () => "2 s at the swap",
    total: (rows) => duration(rows / 500_000),
    rollback: "before the swap",
  },
  {
    name: "Alter in place",
    lock: (rows) => duration(rows / 250_000),
    total: (rows) => duration(rows / 250_000),
    rollback: "restore a backup",
  },
];

const TH = cn(KICKER, "bg-well text-text-subtle h-8 px-3 text-left whitespace-nowrap");

const TD = "border-hairline h-9 border-t px-3 whitespace-nowrap";

/** "Which way should we migrate?": three options in a table, the recommendation highlighted. */
export function MigrationOptions({ mode }: { readonly mode: PvMode }) {
  const [millions, setMillions] = useShared("migration.rows", 40);
  const rows = millions * 1_000_000;

  return (
    <PvBody mode={mode}>
      <PvSlider
        label="Rows in the sessions table"
        value={millions}
        min={1}
        max={200}
        step={1}
        shown={`${millions} M`}
        onChange={setMillions}
      />
      <div
        className="overflow-x-auto rounded-[10px]"
        style={{ boxShadow: "inset 0 0 0 1px var(--color-hairline)" }}
      >
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className={TH}>Option</th>
              <th className={TH}>Write lock</th>
              <th className={TH}>Total time</th>
              <th className={TH}>Rollback</th>
            </tr>
          </thead>
          <tbody>
            {OPTIONS.map((option) => (
              <tr
                key={option.name}
                className={cn(
                  "text-[13px] leading-[18px]",
                  option.recommended === true
                    ? "text-text-strong bg-[color-mix(in_oklab,var(--color-text-strong)_3%,transparent)] font-medium"
                    : "text-text-default"
                )}
              >
                <td className={TD}>{option.name}</td>
                <td className={cn(TD, "font-mono tabular-nums")}>{option.lock(rows)}</td>
                <td className={cn(TD, "font-mono tabular-nums")}>{option.total(rows)}</td>
                <td className={TD}>{option.rollback}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <PvCard>
        <p>
          <span className="text-text-strong font-medium">Recommended: expand and contract.</span>{" "}
          Add the new columns, write to both, backfill in batches, then drop the old columns. Writes
          never stop.
        </p>
      </PvCard>
    </PvBody>
  );
}

type Step = { readonly title: string; readonly detail: string; readonly workers: number };

const STEPS: readonly Step[] = [
  { title: "Ship batching behind a flag, off", detail: "No change in behaviour.", workers: 0 },
  {
    title: "Turn it on for 5% of workers",
    detail: "Writes on those workers fell 95%.",
    workers: 5,
  },
  {
    title: "Watch p95 write latency for 24 hours",
    detail: "If it rises more than 20 ms, turn the flag off.",
    workers: 5,
  },
  { title: "Turn it on for 25% of workers", detail: "Watch for another 24 hours.", workers: 25 },
  { title: "Turn it on for every worker", detail: "Keep the flag for one week.", workers: 100 },
  {
    title: "Remove the one-write-per-job path",
    detail: "A follow-up change, then delete the flag.",
    workers: 100,
  },
];

type StepState = "done" | "current" | "next";

const stateOf = (index: number, done: number): StepState => {
  if (index < done) return "done";

  return index === done ? "current" : "next";
};

const CIRCLE: Record<StepState, string> = {
  done: "bg-well text-text-subtle",
  current: "bg-context-tools text-panel font-semibold",
  next: "text-text-subtle",
};

const TITLE: Record<StepState, string> = {
  done: "text-text-subtle",
  current: "text-text-strong font-medium",
  next: "text-text-default",
};

function StepItem({
  step,
  index,
  state,
  last,
}: {
  readonly step: Step;
  readonly index: number;
  readonly state: StepState;
  readonly last: boolean;
}) {
  return (
    <li className={cn("relative grid grid-cols-[20px_1fr] gap-x-3", !last && "pb-3.5")}>
      <span
        style={
          state === "current" ? undefined : { boxShadow: `inset 0 0 0 1px ${PV_BORDER_STRONG}` }
        }
        className={cn(
          "row-span-2 grid size-5 place-items-center rounded-full font-mono text-[11px] leading-[14px] font-medium",
          CIRCLE[state]
        )}
      >
        {index + 1}
      </span>
      {last ? null : (
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-[22px] bottom-0.5 left-[9px] w-0.5 rounded-[1px]",
            state === "done"
              ? "bg-context-tools"
              : "bg-[color-mix(in_oklab,var(--color-text-strong)_9%,transparent)]"
          )}
        />
      )}
      <span className={cn("text-[13px] leading-5", TITLE[state])}>{step.title}</span>
      <span className="text-text-subtle text-[12px] leading-4">{step.detail}</span>
    </li>
  );
}

/** "What's the rollout plan?": steps with done and current, and a button to mark the current one done. */
export function RolloutPlan({ mode }: { readonly mode: PvMode }) {
  const [done, setDone] = useShared("rollout.done", 2);
  const current = STEPS[done];
  const workers = STEPS[Math.max(0, done - 1)]?.workers ?? 0;

  return (
    <PvBody mode={mode}>
      <PvStats>
        <PvStat label="Progress" value={`${done} of ${STEPS.length}`} sub="steps done" />
        <PvStat label="Workers batching" value={done === 0 ? "0%" : `${workers}%`} />
      </PvStats>
      <ol aria-label="Rollout steps" className="m-0 list-none p-0">
        {STEPS.map((step, index) => (
          <StepItem
            key={step.title}
            step={step}
            index={index}
            state={stateOf(index, done)}
            last={index === STEPS.length - 1}
          />
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <PvButton primary disabled={current === undefined} onClick={() => setDone(done + 1)}>
          {current === undefined ? "Rollout complete" : `Mark step ${done + 1} done`}
        </PvButton>
        <PvButton disabled={done === 0} onClick={() => setDone(done - 1)}>
          Undo
        </PvButton>
      </div>
    </PvBody>
  );
}
