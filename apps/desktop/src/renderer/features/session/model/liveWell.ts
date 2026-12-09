/**
 * The live Turn well (DESIGN.md, Tool runs; Paper X-D "Tool run"): while a Turn or Subagent
 * works, the calls since it last spoke gather into one well instead of a finished-looking
 * Tool Run line. It reads a summary, "STEP 3 · OF 4" when the agent keeps a plan, the steps
 * done, the call running now raised, and the steps to come; without a plan, the last few
 * calls stack above the current one. When the work ends the same calls fold as usual.
 */
import {
  entriesInStartOrder,
  type SubagentView,
  type TurnView,
} from "../../../store/sessionModel.ts";
import {
  completedItemView,
  isUserShell,
  type ItemView,
  liveItemView,
  type PlanStep,
} from "./items.ts";
import { plural } from "./format.ts";
import type { RunSummary } from "./gitClauses.ts";
import { type Entry, groupItems, runKind, runSummary, toolLabel } from "./runs.ts";

/** Finished calls a plan-less well stacks above the current one. */
export const STACKED_CALLS = 3;

export interface WellPlan {
  readonly steps: ReadonlyArray<PlanStep>;
  /** One-based, for the kicker: the step in progress, else the next pending one. */
  readonly step: number;
  /** Per step, what its finished calls did ("4 files"); null when none are known to be its. */
  readonly meta: ReadonlyArray<string | null>;
}

/** The finished part of a well: the same objects while only the running calls change. */
export interface Settled {
  /** Calls that ended, oldest first: failed ones included. */
  readonly finished: ReadonlyArray<ItemView>;
  /** The finished calls in words ("Read 3 files, ran 4 commands, 1 call failed"); null before any. */
  readonly summary: RunSummary | null;
}

export interface LiveWellView extends Settled {
  /** The first call's id: stable while later calls join. */
  readonly id: string;
  /** Calls running now, raised. */
  readonly current: ReadonlyArray<ItemView>;
  /** The agent's latest plan; null when it keeps none. */
  readonly plan: WellPlan | null;
}

type Call = Extract<ItemView, { kind: "command" | "files" | "tool" }>;

const isCall = (item: ItemView): item is Call =>
  item.kind === "command" || item.kind === "files" || item.kind === "tool";

/** Running, or still streaming its input. */
export const isRunning = (item: ItemView): boolean =>
  item.live || (isCall(item) && item.status === "running");

/**
 * Whether a call belongs in the well: whatever would fold into a Tool Run once finished, and
 * a failed or declined one; Polaris's own tools, Visualizations and computer use keep their rows.
 */
const joinsWell = (item: ItemView): boolean => {
  if (!isCall(item)) return false;

  if (item.kind !== "tool") return true;

  return runKind({ ...item, live: false, status: "completed" }) !== null;
};

/** Entries that may sit inside the well without breaking it. */
const inWell = (entry: Entry): boolean => {
  switch (entry.kind) {
    case "run":
      return entry.memory !== true;
    case "sources":
      return true;
    case "item": {
      const { item } = entry;

      if (item.kind === "plan") return true;

      if (item.kind === "reasoning") return !item.live;

      return joinsWell(item);
    }

    default:
      return false;
  }
};

const callsOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<ItemView> =>
  entries.flatMap((entry) => {
    if (entry.kind === "run") return entry.items.filter(isCall);

    return entry.kind === "item" && isCall(entry.item) ? [entry.item] : [];
  });

/** The kicker's step: the one in progress, else the first pending, else the last. */
const currentStep = (steps: ReadonlyArray<PlanStep>): number => {
  const doing = steps.findIndex((s) => s.status === "in-progress");

  if (doing !== -1) return doing + 1;
  const next = steps.findIndex((s) => s.status === "pending");

  return next === -1 ? steps.length : next + 1;
};

type PlanItem = Extract<ItemView, { kind: "plan" }>;

const latestPlan = (items: ReadonlyArray<ItemView>): PlanItem | null => {
  const plan = items.findLast((item) => item.kind === "plan");

  return plan?.kind === "plan" && plan.steps.length > 0 ? plan : null;
};

const doingText = (plan: PlanItem | null) =>
  plan?.steps.find((step) => step.status === "in-progress")?.text ?? null;

/**
 * Each finished call's step: the one in progress in the latest plan before it (a plan the
 * agent rewrites mid-Turn moves the calls after it to its new step).
 */
const callsByStep = (ordered: ReadonlyArray<ItemView>, before: PlanItem | null) => {
  const byStep = new Map<string, Array<ItemView>>();
  let step = doingText(before);

  for (const item of ordered) {
    if (item.kind === "plan") step = doingText(item);
    else if (step !== null && isCall(item) && !isRunning(item))
      byStep.set(step, [...(byStep.get(step) ?? []), item]);
  }

  return byStep;
};

const planCache = new WeakMap<PlanItem, { readonly settled: Settled; readonly plan: WellPlan }>();

/** The plan as the well draws it, the same object while the plan and finished calls hold. */
const planOf = (
  plan: PlanItem,
  settled: Settled,
  ordered: ReadonlyArray<ItemView>,
  before: PlanItem | null
): WellPlan => {
  const hit = planCache.get(plan);

  if (hit?.settled === settled) return hit.plan;
  const byStep = callsByStep(ordered, before);

  const shown: WellPlan = {
    steps: plan.steps,
    step: currentStep(plan.steps),
    meta: plan.steps.map((step) =>
      step.status === "completed" ? stepMeta(byStep.get(step.text) ?? []) : null
    ),
  };

  planCache.set(plan, { settled, plan: shown });

  return shown;
};

/** "STEP 3 · OF 4" (DESIGN.md, Instrument touches). */
export const stepKicker = (plan: WellPlan): string => `STEP ${plan.step} · OF ${plan.steps.length}`;

/** A call that ended badly: failed, declined, or a command with a non-zero exit. */
export const callFailed = (item: ItemView): boolean => {
  if (!isCall(item)) return false;

  if (item.status === "failed" || item.status === "declined") return true;

  return item.kind === "command" && item.exitCode !== null && item.exitCode !== 0;
};

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const summaryOf = (finished: ReadonlyArray<ItemView>): RunSummary | null => {
  const failures = finished.filter(callFailed).length;
  const ok = finished.some((item) => runKind(item) !== null) ? runSummary(finished) : null;
  const failed = failures === 0 ? null : `${plural(failures, "call")} failed`;

  if (ok === null) return failed === null ? null : [{ kind: "text", text: capitalize(failed) }];

  return failed === null ? ok : [...ok, { kind: "text", text: `, ${failed}` }];
};

const EMPTY: Settled = { finished: [], summary: null };

/** Keyed by the first finished call, which stays the same object while the well grows. */
const settledCache = new WeakMap<ItemView, Settled>();

const sameCalls = (a: ReadonlyArray<ItemView>, b: ReadonlyArray<ItemView>) =>
  a.length === b.length && a.every((item, n) => item === b[n]);

/** The finished part, reused while a delta only moves the running calls. */
export const settle = (finished: ReadonlyArray<ItemView>): Settled => {
  const first = finished[0];

  if (first === undefined) return EMPTY;
  const hit = settledCache.get(first);

  if (hit !== undefined && sameCalls(hit.finished, finished)) return hit;
  const settled = { finished, summary: summaryOf(finished) };

  settledCache.set(first, settled);

  return settled;
};

/** What a step's finished calls did, in a word: "4 files", "3 commands", "5 calls". */
export const stepMeta = (calls: ReadonlyArray<ItemView>): string | null => {
  if (calls.length === 0) return null;
  const kinds = new Set(calls.map(runKind));
  const [only] = kinds;

  if (kinds.size === 1 && (only === "read" || only === "edit")) {
    const files = new Set(
      calls.flatMap((c) => {
        if (c.kind === "files") return c.changes.map((change) => change.path);

        return c.kind === "tool" ? [c.file?.path ?? c.id] : [c.id];
      })
    );

    return plural(files.size, "file");
  }

  return kinds.size === 1 && only === "shell"
    ? plural(calls.length, "command")
    : plural(calls.length, "call");
};

/** The tail of entries the well takes: from the last one that breaks it, then live thinking. */
const tailStart = (entries: ReadonlyArray<Entry>) => {
  let to = entries.length;
  const last = entries[to - 1];

  // Thinking right now follows the well; the calls before it are still this stretch's.
  if (last?.kind === "item" && last.item.kind === "reasoning" && last.item.live) to--;
  let from = to;

  for (let before = entries[from - 1]; before !== undefined && inWell(before);) {
    from--;
    before = entries[from - 1];
  }

  return { from, to };
};

/** Items in order across entries: a run's own, else the entry's item. */
const itemsOf = (entries: ReadonlyArray<Entry>): ReadonlyArray<ItemView> =>
  entries.flatMap((entry) => {
    if (entry.kind === "run") return entry.items;

    return entry.kind === "item" ? [entry.item] : [];
  });

/**
 * A working Turn's or Subagent's entries with the calls since it last spoke gathered into one
 * well; unchanged when it isn't working or has made no call since. The finished part keeps its
 * objects across deltas that only stream the running calls (`settle`).
 */
export const withLiveWell = (
  entries: ReadonlyArray<Entry>,
  working: boolean
): ReadonlyArray<Entry> => {
  if (!working) return entries;
  const { from, to } = tailStart(entries);
  const tail = entries.slice(from, to);
  const calls = callsOf(tail);
  const first = calls[0];

  if (first === undefined) return entries;
  const ordered = itemsOf(tail);
  const settled = settle(calls.filter((call) => !isRunning(call)));
  const before = latestPlan(itemsOf(entries.slice(0, from)));
  const plan = latestPlan(ordered) ?? before;

  const well: Entry = {
    kind: "well",
    well: {
      id: first.id,
      ...settled,
      current: calls.filter(isRunning),
      plan: plan === null ? null : planOf(plan, settled, ordered, before),
    },
  };

  // The sources pill moves to the Turn's lead row anyway; it stays out of the well.
  const sources = tail.filter((entry) => entry.kind === "sources");

  return [...entries.slice(0, from), ...sources, well, ...entries.slice(to)];
};

/** The well's finished calls as a plan-less stack shows them: the last few. */
export const stackedCalls = (finished: ReadonlyArray<ItemView>): ReadonlyArray<ItemView> =>
  finished.slice(-STACKED_CALLS);

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** A call as one line of the well: its verb and what it acted on ("Edited", "index.html"). */
export interface CallLine {
  readonly verb: string | null;
  readonly subject: string;
  /** The subject is a command or a path, set in mono. */
  readonly mono: boolean;
}

export const callLine = (item: ItemView): CallLine => {
  const running = isRunning(item);

  switch (item.kind) {
    case "command":
      return item.command === ""
        ? { verb: "Running a command", subject: "", mono: false }
        : { verb: null, subject: `$ ${item.command}`, mono: true };
    case "files": {
      const [first] = item.changes;
      const more = item.changes.length - 1;
      const subject = first === undefined ? "" : baseName(first.path);

      return {
        verb: running ? (item.writing ? "Writing" : "Editing") : "Edited",
        subject: more > 0 ? `${subject} +${more}` : subject,
        mono: true,
      };
    }

    case "tool":
      return { verb: toolLabel(item), subject: item.summary, mono: false };
    default:
      return { verb: null, subject: "", mono: false };
  }
};

/** A Turn's or a Subagent's feed, as the store keeps it. */
export type WellFeed = TurnView | SubagentView;

const feedWorking = (feed: WellFeed) =>
  "turn" in feed ? feed.turn.status === "working" : feed.subagent.status === "working";

/**
 * The live well of a Turn or Subagent on its own, for a surface without the conversation's
 * rows (Output's Subagent preview); null once it stops working or makes no call.
 */
export const feedWell = (feed: WellFeed): LiveWellView | null => {
  const items = entriesInStartOrder(feed)
    .filter((entry) => !isUserShell(entry.kind === "completed" ? entry.item : entry.live.item))
    .map((entry) =>
      entry.kind === "completed"
        ? completedItemView(entry.item)
        : liveItemView(entry.id, entry.live)
    );

  const entries = withLiveWell(groupItems(items), feedWorking(feed));
  const well = entries.findLast((entry) => entry.kind === "well");

  return well?.kind === "well" ? well.well : null;
};
