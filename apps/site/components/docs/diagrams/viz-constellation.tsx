"use client";

import { cn } from "@polaris/ui";
import {
  KICKER,
  PV_BORDER_STRONG,
  PvBody,
  PvCard,
  PvLegend,
  type PvMode,
  PvSlider,
  PvStat,
  PvStats,
  SERIES,
  useShared,
} from "./viz-kit";

type PlannedTask = {
  readonly id: string;
  readonly title: string;
  /** Estimated minutes of work. */
  readonly minutes: number;
  readonly deps: readonly string[];
  readonly brief: string;
  readonly checks: string;
  /** A gate runs no worker: it opens when every task it depends on is accepted. */
  readonly gate?: boolean;
};

const TASKS: readonly PlannedTask[] = [
  {
    id: "A1",
    title: "Schema migration",
    minutes: 20,
    deps: [],
    brief: "Add the billing_accounts and invoices tables, with a migration that can roll back.",
    checks: "bun run db:check",
  },
  {
    id: "A2",
    title: "Billing fixtures",
    minutes: 10,
    deps: [],
    brief: "Seed test accounts on each plan, with Stripe test customers.",
    checks: "bun test fixtures",
  },
  {
    id: "B1",
    title: "Billing API",
    minutes: 35,
    deps: ["A1"],
    brief: "Endpoints to read the plan, change it and list invoices.",
    checks: "bun test api/billing",
  },
  {
    id: "B2",
    title: "Settings page",
    minutes: 40,
    deps: ["A1"],
    brief: "The Billing tab in Settings: the plan, the card and past invoices.",
    checks: "bun test web/settings, a screenshot in both themes",
  },
  {
    id: "B3",
    title: "Stripe webhooks",
    minutes: 25,
    deps: ["A1", "A2"],
    brief: "Handle invoice.paid and customer.subscription.updated, and verify signatures.",
    checks: "bun test webhooks, a replay of the fixtures' events",
  },
  {
    id: "C1",
    title: "End-to-end tests",
    minutes: 20,
    deps: ["B1", "B2", "B3"],
    brief: "Change a plan in the browser and see the webhook update the page.",
    checks: "bun run e2e billing",
  },
  {
    id: "G1",
    title: "Ship",
    minutes: 5,
    deps: ["C1"],
    brief: "Opens when C1 is accepted. The lead runs every check on the lead branch.",
    checks: "bun run check",
    gate: true,
  },
];

type Slot = { readonly id: string; readonly end: number; readonly gate: boolean };

type Schedule = {
  readonly starts: ReadonlyMap<string, number>;
  readonly total: number;
  readonly peak: number;
};

const busy = (running: readonly Slot[]) => running.filter((slot) => !slot.gate).length;

/** Starts every task whose dependencies are done, while a worker is free. Gates need no worker. */
function startReady(
  pending: PlannedTask[],
  running: Slot[],
  done: ReadonlySet<string>,
  at: number,
  limit: number,
  starts: Map<string, number>
) {
  for (const task of [...pending]) {
    const ready = task.deps.every((dep) => done.has(dep));
    const gate = task.gate === true;

    if (!ready || (!gate && busy(running) >= limit)) continue;
    running.push({ id: task.id, end: at + task.minutes, gate });
    starts.set(task.id, at);
    pending.splice(pending.indexOf(task), 1);
  }
}

/** When each task would start with `limit` workers, and when the constellation finishes. */
function schedule(limit: number): Schedule {
  const pending = [...TASKS];
  const done = new Set<string>();
  const starts = new Map<string, number>();
  let running: Slot[] = [];
  let at = 0;
  let peak = 0;

  while (pending.length > 0 || running.length > 0) {
    startReady(pending, running, done, at, limit, starts);
    peak = Math.max(peak, busy(running));
    at = Math.min(...running.map((slot) => slot.end));

    for (const slot of running) if (slot.end <= at) done.add(slot.id);
    running = running.filter((slot) => slot.end > at);
  }

  return { starts, total: at, peak };
}

const SEQUENTIAL = schedule(1).total;

const byId = new Map(TASKS.map((task) => [task.id, task]));

/** A task's wave: one more than its deepest dependency, so a wave only waits on earlier waves. */
function waveOf(task: PlannedTask): number {
  return Math.max(0, ...task.deps.map((dep) => 1 + waveOf(byId.get(dep) ?? task)));
}

const WAVES: readonly (readonly PlannedTask[])[] = TASKS.reduce<PlannedTask[][]>((waves, task) => {
  const wave = waveOf(task);
  waves[wave] = [...(waves[wave] ?? []), task];

  return waves;
}, []);

const clock = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  if (hours === 0) return `${rest} min`;

  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
};

const when = (start: number) => (start === 0 ? "starts right away" : `starts at ${clock(start)}`);

const list = (ids: readonly string[]) => (ids.length === 0 ? "nothing" : ids.join(", "));

type Mark = "selected" | "waits" | "unblocks" | null;

const BAR: Record<NonNullable<Mark>, string | undefined> = {
  selected: undefined,
  waits: SERIES[0],
  unblocks: SERIES[1],
};

function TaskNode({
  task,
  start,
  mark,
  onSelect,
}: {
  readonly task: PlannedTask;
  readonly start: number;
  readonly mark: Mark;
  readonly onSelect: () => void;
}) {
  const bar = mark === null ? undefined : BAR[mark];

  return (
    <button
      type="button"
      aria-pressed={mark === "selected"}
      onClick={onSelect}
      style={{
        boxShadow: `inset 0 0 0 1px ${PV_BORDER_STRONG}${bar === undefined ? "" : `, inset 3px 0 0 ${bar}`}`,
        outlineColor: "var(--color-text-strong)",
      }}
      className={cn(
        "flex w-full min-w-0 cursor-pointer flex-col items-start gap-0.5 rounded-[8px] py-2 pr-3 pl-3.5 text-left",
        task.gate === true ? "bg-transparent" : "bg-well",
        task.gate === true && "border border-dashed border-[color:var(--color-text-faint)]",
        mark === "selected" && "outline-2 outline-offset-2"
      )}
    >
      <span className="flex w-full min-w-0 items-baseline gap-2">
        <span className="text-text-subtle shrink-0 font-mono text-[11px] leading-4">{task.id}</span>
        <span className="text-text-strong truncate text-[13px] leading-[18px] font-medium">
          {task.title}
        </span>
      </span>
      <span className="text-text-subtle w-full truncate text-[12px] leading-4">
        {task.gate === true
          ? `gate · opens at ${clock(start)}`
          : `${task.minutes} min · ${when(start)}`}
      </span>
    </button>
  );
}

function markOf(task: PlannedTask, picked: PlannedTask): Mark {
  if (task === picked) return "selected";

  if (picked.deps.includes(task.id)) return "waits";

  return task.deps.includes(picked.id) ? "unblocks" : null;
}

/** "Show me the task graph before you start": waves of tasks, a workers knob and each task's brief. */
export function ConstellationPlan({ mode }: { readonly mode: PvMode }) {
  const [workers, setWorkers] = useShared("constellation.workers", 3);
  const [pickedIndex, setPicked] = useShared("constellation.task", 4);
  const plan = schedule(workers);
  const picked = TASKS[pickedIndex] ?? TASKS[0];

  if (picked === undefined) return null;
  const unblocks = TASKS.flatMap((task) => (task.deps.includes(picked.id) ? [task.id] : []));
  const wide = schedule(TASKS.length).peak;

  return (
    <PvBody mode={mode}>
      <PvStats>
        <PvStat label="Tasks" value={`${TASKS.length - 1} + gate`} sub={`${WAVES.length} waves`} />
        <PvStat
          label="Finishes in"
          value={clock(plan.total)}
          sub={`one at a time: ${clock(SEQUENTIAL)}`}
        />
        <PvStat
          label="Workers busy"
          value={`${plan.peak} at most`}
          sub={workers > wide ? `the graph is only ${wide} wide` : "of the workers you allow"}
        />
      </PvStats>
      <PvSlider
        label="Workers at once"
        value={workers}
        min={1}
        max={4}
        step={1}
        shown={String(workers)}
        onChange={setWorkers}
      />
      <PvLegend
        items={[
          { label: `${picked.id} waits on`, color: SERIES[0] },
          { label: `${picked.id} unblocks`, color: SERIES[1] },
        ]}
      />
      <ol aria-label="Planned tasks by wave" className="m-0 grid list-none gap-3 p-0">
        {WAVES.map((wave, index) => (
          <li key={wave.map((task) => task.id).join()} className="flex min-w-0 flex-col gap-2">
            <span className={cn(KICKER, "text-text-subtle")}>
              {index === 0 ? "Starts first" : `Wave ${index + 1}`}
            </span>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
              {wave.map((task) => (
                <TaskNode
                  key={task.id}
                  task={task}
                  start={plan.starts.get(task.id) ?? 0}
                  mark={markOf(task, picked)}
                  onSelect={() => setPicked(TASKS.indexOf(task))}
                />
              ))}
            </div>
          </li>
        ))}
      </ol>
      <PvCard>
        <div aria-live="polite" className="flex flex-col gap-1">
          <p>
            <span className="text-text-strong font-medium">
              {picked.id} · {picked.title}.
            </span>{" "}
            {picked.brief}
          </p>
          <p className="text-text-subtle text-[12px] leading-4">
            Checks: {picked.checks} · waits on {list(picked.deps)} · unblocks {list(unblocks)}
          </p>
        </div>
      </PvCard>
    </PvBody>
  );
}
