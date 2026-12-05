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
import { type Entry, groupItems, runKind, runSummary, toolLabel } from "./runs.ts";

/** Finished calls a plan-less well stacks above the current one. */
export const STACKED_CALLS = 3;

export interface WellPlan {
  readonly steps: ReadonlyArray<PlanStep>;
  /** One-based, for the kicker: the step in progress, else the next pending one. */
  readonly step: number;
}

export interface LiveWellView {
  /** The first call's id: stable while later calls join. */
  readonly id: string;
  /** The finished calls in words ("Read 3 files, ran 4 commands"); null before any succeeded. */
  readonly summary: string | null;
  /** Calls that ended, oldest first: failed ones included. */
  readonly finished: ReadonlyArray<ItemView>;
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

/** The latest plan among items, as the well draws it; null when there is none or it is empty. */
export const wellPlan = (items: ReadonlyArray<ItemView>): WellPlan | null => {
  const plan = items.findLast((item) => item.kind === "plan");

  if (plan?.kind !== "plan" || plan.steps.length === 0) return null;

  return { steps: plan.steps, step: currentStep(plan.steps) };
};

/** "STEP 3 · OF 4" (DESIGN.md, Instrument touches). */
export const stepKicker = (plan: WellPlan): string => `STEP ${plan.step} · OF ${plan.steps.length}`;

const summaryOf = (finished: ReadonlyArray<ItemView>): string | null =>
  finished.some((item) => runKind(item) !== null) ? runSummary(finished) : null;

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

/**
 * A working Turn's or Subagent's entries with the calls since it last spoke gathered into one
 * well; unchanged when it isn't working or has made no call since.
 */
export const withLiveWell = (
  entries: ReadonlyArray<Entry>,
  working: boolean,
  plan: WellPlan | null
): ReadonlyArray<Entry> => {
  if (!working) return entries;
  const { from, to } = tailStart(entries);
  const tail = entries.slice(from, to);
  const calls = callsOf(tail);
  const first = calls[0];

  if (first === undefined) return entries;
  const finished = calls.filter((call) => !isRunning(call));

  const well: Entry = {
    kind: "well",
    well: {
      id: first.id,
      summary: summaryOf(finished),
      finished,
      current: calls.filter(isRunning),
      plan,
    },
  };

  // The sources pill moves to the Turn's lead row anyway; it stays out of the well.
  const sources = tail.filter((entry) => entry.kind === "sources");

  return [...entries.slice(0, from), ...sources, well, ...entries.slice(to)];
};

/** The well's finished calls as a plan-less stack shows them: the last few. */
export const stackedCalls = (well: LiveWellView): ReadonlyArray<ItemView> =>
  well.finished.slice(-STACKED_CALLS);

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

  const entries = withLiveWell(groupItems(items), feedWorking(feed), wellPlan(items));
  const well = entries.findLast((entry) => entry.kind === "well");

  return well?.kind === "well" ? well.well : null;
};
