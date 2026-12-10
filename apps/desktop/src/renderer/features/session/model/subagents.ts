/**
 * A Subagent as the conversation shows it, under the Turn that spawned it:
 * its task, what it is doing now, its own items (grouped like the Turn's),
 * and its final report: the Harness's report (Claude's SubagentHandback), else
 * its last message, else what its Agent call returned to the Turn.
 */
import { Option, Predicate, Schema } from "effect";
import type { HarnessKind, SessionId, Subagent, TurnItem } from "@polaris/protocol";
import type { SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { polarisSource, subagentName } from "./polarisSubagent.ts";
import { completedItemView, type ItemView, liveItemView } from "./items.ts";
import { withLiveWell } from "./liveWell.ts";
import { type Entry, groupItems, toolActivity } from "./runs.ts";

export interface SubagentCard {
  readonly id: string;
  readonly subagent: Subagent;
  /** What the Turn asked it to do, when the call says. */
  readonly task: string | null;
  readonly entries: ReadonlyArray<Entry>;
  /** Its final answer, once it has one. */
  readonly report: string | null;
  /** One line on what it is doing now, while it works. */
  readonly activity: string | null;
  /** A Polaris Subagent's own feed (ADR 0143); a Harness's Subagent is always live. */
  readonly feed?: SubagentFeed;
}

/**
 * Where a Polaris Subagent's own feed stands: its Snapshot not in yet, in and empty, live,
 * cached Turns shown while it catches up (stale), or its Host away. Only live and empty take
 * actions; stale and away keep what was shown, dimmed and stilled.
 */
export type SubagentFeed = "loading" | "empty" | "live" | "stale" | "away";

/** What it shows is not current: its Host away, or its feed still loading or catching up. */
export const feedStill = (feed: SubagentFeed | undefined): boolean =>
  feed === "away" || feed === "stale" || feed === "loading";

/** The Daemon cuts a Polaris Subagent's report to its final message's first 16,000 characters. */
const REPORT_LIMIT = 16_000;

type ToolCall = Extract<TurnItem, { readonly _tag: "ToolCall" }>;

const NonBlank = Schema.String.check(Schema.isPattern(/\S/));

/** Claude's Agent call input: the task and its short title. */
const decodeAgentInput = Schema.decodeUnknownOption(
  Schema.Struct({ prompt: Schema.optional(NonBlank), description: Schema.optional(NonBlank) })
);

/** A tool's result: plain text, or MCP-style content parts (Claude's Agent result). */
const decodeResult = Schema.decodeUnknownOption(
  Schema.Union([
    NonBlank,
    Schema.Struct({
      content: Schema.Array(Schema.Struct({ text: Schema.optional(Schema.String) })),
    }),
  ])
);

/** The task: the call's `prompt` (Claude's Agent tool), else its description. */
const taskOf = (call: ToolCall | undefined) =>
  call === undefined
    ? null
    : Option.match(decodeAgentInput(call.input), {
        onNone: () => null,
        onSome: (input) => input.prompt ?? input.description ?? null,
      });

/** Text a tool call returned: a string, or the text parts of a `content` array. */
export const resultText = (output: ToolCall["output"]): string | null =>
  Option.match(decodeResult(output), {
    onNone: () => null,
    onSome: (result) => {
      if (Predicate.isString(result)) return result;

      const text = result.content
        .flatMap((part) => (part.text === undefined ? [] : [part.text]))
        .join("\n\n")
        .trim();

      return text === "" ? null : text;
    },
  });

const ACTIVITY: Partial<Record<ItemView["kind"], (item: ItemView) => string>> = {
  message: () => "Writing",
  reasoning: () => "Thinking",
  command: (i) =>
    i.kind === "command" && i.command !== "" ? `Running ${i.command}` : "Running a command",
  files: (i) => (i.kind === "files" ? `Editing ${i.changes[0]?.path ?? "files"}` : "Editing"),
  tool: (i) => (i.kind === "tool" ? toolActivity(i) : "Using a tool"),
};

const activityOf = (live: ReadonlyArray<ItemView>, done: ReadonlyArray<ItemView>) => {
  const now = live.at(-1) ?? done.at(-1);

  return now === undefined ? "Starting" : (ACTIVITY[now.kind]?.(now) ?? "Working");
};

type Message = Extract<TurnItem, { readonly _tag: "AssistantMessage" }>;

const isMessage = (item: TurnItem): item is Message =>
  Predicate.isTagged(item, "AssistantMessage") && item.text.trim() !== "";

const foldedMessage = (item: TurnItem | null) =>
  Predicate.isTagged(item, "AssistantMessage") && item.folded === true;

/** The message a handed report repeats: the same text, or its start when the Daemon cut it. */
const repeats = (report: string) => (item: TurnItem) =>
  isMessage(item) &&
  (item.text.trim() === report.trim() ||
    (report.length >= REPORT_LIMIT && item.text.startsWith(report)));

const subagentReport = (view: SubagentView, call: ToolCall | undefined, inspectFolded: boolean) => {
  const handed = view.subagent.report ?? null;

  // The loaded message shows once, whole; the handed copy (capped) only when it isn't loaded.
  if (handed !== null) {
    const loaded = view.items.findLast(repeats(handed));

    return loaded !== undefined && isMessage(loaded)
      ? { text: loaded.text, itemId: loaded.id }
      : { text: handed, itemId: undefined };
  }

  if (view.subagent.status === "working") return { text: null };
  const last = view.items.findLast(isMessage);

  // A folded final message must not fall back to the Agent call's copy of the result.
  if (last !== undefined && !inspectFolded && foldedMessage(last)) return { text: null };

  return { text: last?.text ?? resultText(call?.output), itemId: last?.id };
};

export const subagentCard = (
  view: SubagentView,
  call: ToolCall | undefined,
  inspectFolded = false
): SubagentCard => {
  const { text: report, itemId } = subagentReport(view, call, inspectFolded);

  // The report shows on its own under the card; the transcript keeps everything else visible.
  const done = view.items.flatMap((item) =>
    item.id === itemId || (!inspectFolded && foldedMessage(item)) ? [] : [completedItemView(item)]
  );

  const live = [...view.live].flatMap(([id, item]) =>
    !inspectFolded && foldedMessage(item.item) ? [] : [liveItemView(id, item)]
  );

  const working = view.subagent.status === "working";

  return {
    id: view.subagent.id,
    subagent: view.subagent,
    task: taskOf(call),
    entries: withLiveWell(groupItems([...done, ...live]), working),
    report,
    activity: working ? activityOf(live, done) : null,
  };
};

/**
 * One Subagent in the roster the composer's moons, their popover and the conversation's
 * "Waiting on" share: agent type, task, and what it is doing or how it ended.
 */
export interface RosterRow {
  readonly id: string;
  /** Its place among its Turn's Subagents: its moon. */
  readonly index: number;
  /** Its agent type, or a Polaris Subagent's name. */
  readonly agent: string;
  /** A Polaris Subagent's own Harness, for its moon's hue; null keeps the parent's. */
  readonly harness: HarnessKind | null;
  /** A Polaris Subagent's own Agent Session; null for a Harness's Subagent. */
  readonly session: SessionId | null;
  readonly task: string;
  /** What it is doing while it works, else "done", "failed" or "stopped". */
  readonly status: string;
  readonly working: boolean;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

const ENDED: Record<Exclude<Subagent["status"], "working">, string> = {
  completed: "finished",
  failed: "failed",
  interrupted: "stopped",
};

/** A Polaris Subagent's items are in its own session, so the roster can't say what it does. */
const statusOf = (view: SubagentView): string => {
  if (view.subagent.status !== "working") return ENDED[view.subagent.status];

  return polarisSource(view.subagent) === null
    ? (subagentCard(view, undefined).activity ?? "Working")
    : "working";
};

interface Placed {
  readonly view: SubagentView;
  readonly index: number;
}

/** The latest Turn's Subagents, and those still running from earlier Turns (background ones). */
const rosterViews = (turns: ReadonlyArray<TurnView>): ReadonlyArray<Placed> => {
  const last = turns.length - 1;

  return turns.flatMap((turn, n) =>
    turn.subagents.flatMap((view, index) =>
      n === last || view.subagent.status === "working" ? [{ view, index }] : []
    )
  );
};

/** The session's Subagents, running first: the one selector every surface that counts them reads. */
export const subagentRoster = (turns: ReadonlyArray<TurnView>) => {
  const rows: ReadonlyArray<RosterRow> = rosterViews(turns).map(({ view, index }) => ({
    id: view.subagent.id,
    index,
    agent: subagentName(view.subagent),
    harness: polarisSource(view.subagent)?.harness ?? null,
    session: polarisSource(view.subagent)?.sessionId ?? null,
    task: view.subagent.title,
    status: statusOf(view),
    working: view.subagent.status === "working",
    startedAt: view.subagent.startedAt,
    endedAt: view.subagent.endedAt,
  }));

  const working = rows.filter((r) => r.working);

  return {
    rows: [...working, ...rows.filter((r) => !r.working)],
    working,
    running: working.length,
    done: rows.length - working.length,
  };
};

export type SubagentRoster = ReturnType<typeof subagentRoster>;

/** A Subagent of any Turn as Output's Subagent tab shows it, with its moon; null once it's gone. */
export const findSubagent = (
  turns: ReadonlyArray<TurnView>,
  id: string | null,
  inspectFolded = false
): { readonly card: SubagentCard; readonly index: number } | null => {
  if (id === null) return null;

  for (const turn of turns) {
    const index = turn.subagents.findIndex((v) => v.subagent.id === id);
    const view = turn.subagents[index];

    if (view === undefined) continue;
    const parent = view.subagent.parentItemId;

    const call = turn.items.find(
      (i): i is ToolCall => Predicate.isTagged(i, "ToolCall") && i.id === parent
    );

    return { card: subagentCard(view, call, inspectFolded), index };
  }

  return null;
};
