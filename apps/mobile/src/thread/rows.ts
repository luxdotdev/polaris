/**
 * The thread as flat rows for a virtualized list (MX-E): every Turn in order, its prompt,
 * replies and numbered tool steps; finished calls in a row fold into a run until opened
 * (`steps.ts`); a stopped or failed Turn ends on that word. A Turn's rows are cached on its
 * entry, so text streaming into the latest Turn rebuilds only that Turn's rows.
 */
import type {
  Actor,
  Attachment,
  CommentId,
  SessionState,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import type { FollowUp } from "./composer.ts";
import { Match, Predicate } from "effect";
import type { Session, TurnEntry } from "./fold.ts";
import { compactionLine } from "./idleCompaction.ts";
import { elapsed } from "./labels.ts";
import type { OutgoingSteer } from "./outbox.ts";
import type { OutgoingSend } from "./sends.ts";
import { runKind, runSummary, toolLabel, toolParts } from "./steps.ts";
import { reportsLine, type SubagentLine, subagentLine } from "./subagents.ts";
import { type Visualization, visualizationOf } from "../visualization/model.ts";
import { turnGroups } from "./turnGroups.ts";
import { foldWatchTurns, isMessageUser, messageText } from "./watch.ts";

/** What a finished Turn's long-press menu needs (MX-J). */
export interface TurnFacts {
  readonly turnId: TurnId;
  /** One-based, as the UI numbers Turns. */
  readonly number: number;
  /** When the Turn started (ISO). */
  readonly startedAt: string;
  /** "4 files · 2 commands · 1m 41s": heads the Turn's menu only, never a line in the thread. */
  readonly receipt: string;
  /** Every reply as Markdown, a blank line apart: what Copy puts on the pasteboard. */
  readonly output: string;
}

export type StepTone = "done" | "active" | "failed";

/** What a sent Turn waits on: the Host to be back, or the user, after it failed. */
export type SendWaiting =
  | { readonly kind: "queued" }
  | { readonly kind: "failed"; readonly error: string };

interface RowBase {
  readonly key: string;
  readonly turnId: string;
}

export type ThreadRow = RowBase &
  (
    | {
        readonly kind: "prompt";
        readonly text: string;
        readonly attachments: ReadonlyArray<Attachment>;
        /** Who sent the Turn, for a shared session's byline; null on older Hosts. */
        readonly actor: Actor | null;
        /** The Comments the Turn carried, shown as quoted cards. */
        readonly commentIds: ReadonlyArray<CommentId>;
      }
    /**
     * A Turn the user didn't send, as one quiet line after the Turn before it: idle compaction,
     * which ends there, or Subagent reports, whose replies follow (ADR 0143).
     */
    | { readonly kind: "quiet"; readonly text: string; readonly ends: boolean }
    /** A steer the Harness took, where it landed in the Turn. */
    | {
        readonly kind: "steered";
        readonly text: string;
        readonly attachments: ReadonlyArray<Attachment>;
      }
    /** A steer or queued follow-up still on its way, or why a steer didn't land. */
    | {
        readonly kind: "outgoing";
        readonly id: string;
        readonly text: string;
        readonly attachments: ReadonlyArray<Attachment>;
        readonly failed: boolean;
        readonly note: string;
      }
    /** A Turn sent from the composer that the thread doesn't show yet (MX-AV). */
    | {
        readonly kind: "send";
        readonly id: string;
        readonly text: string;
        readonly attachments: ReadonlyArray<Attachment>;
        /** Queued while the Host is away; failed, with why. */
        readonly waiting: SendWaiting | null;
      }
    | {
        readonly kind: "reply";
        /** The message's `TurnItem.id`, which a Comment on its text is anchored to. */
        readonly itemId: string;
        readonly text: string;
        /** Its finished Turn, for the long-press menu; null while the Turn works. */
        readonly turn: TurnFacts | null;
      }
    | {
        readonly kind: "step";
        /** Two digits, counted within its Turn: "01". */
        readonly index: string;
        readonly label: string;
        /** The label's verb ("Read", "Ran"), drawn apart from what it touched. */
        readonly verb: string;
        readonly detail: string;
        readonly tone: StepTone;
        /** Files it touched, to mark the one a Critical finding is in. */
        readonly paths: ReadonlyArray<string>;
        /** The first and last rows of a group of steps open and close its well. */
        readonly first: boolean;
        readonly last: boolean;
      }
    | {
        readonly kind: "run";
        /** "Read 3 files, ran 4 commands", as the Desktop App says it. */
        readonly summary: string;
        readonly open: boolean;
        /** As a step's: the first and last of a group open and close its well. */
        readonly first: boolean;
        readonly last: boolean;
      }
    /** A run of Watch Turns folded to one line (ADR 0124); its `message_user` replies follow. */
    | { readonly kind: "watch"; readonly summary: string; readonly open: boolean }
    | { readonly kind: "error"; readonly text: string }
    /** A `visualize` call: its own card, never folded into a run (DESIGN.md, Visualizations). */
    | { readonly kind: "visualization"; readonly visualization: Visualization }
    /** A Subagent the Turn started, read-only, after the Turn's own items (ADR 0143). */
    | { readonly kind: "subagent"; readonly subagent: SubagentLine }
  );

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const firstLine = (text: string) => {
  const trimmed = text.trim();
  const end = trimmed.indexOf("\n");

  return end === -1 ? trimmed : trimmed.slice(0, end);
};

const toneOf = (status: "running" | "completed" | "failed" | "declined"): StepTone =>
  Match.value(status).pipe(
    Match.when("running", (): StepTone => "active"),
    Match.when("completed", (): StepTone => "done"),
    Match.orElse((): StepTone => "failed")
  );

const VERBS = { add: "Created", modify: "Edited", delete: "Deleted" } as const;

type Step = Omit<
  Extract<ThreadRow, { kind: "step" }>,
  "key" | "turnId" | "index" | "first" | "last"
>;

const fileStep = (item: Extract<TurnItem, { _tag: "FileChange" }>): Step => {
  const paths = item.changes.map((change) => change.path);
  const only = item.changes.length === 1 ? item.changes[0] : undefined;
  const running = item.status === "running";

  const label =
    only === undefined
      ? `${running ? "Editing" : "Edited"} ${item.changes.length} files`
      : `${running ? "Writing" : VERBS[only.kind]} ${basename(only.path)}`;

  return {
    kind: "step",
    label,
    verb: only === undefined ? label : label.slice(0, label.indexOf(" ")),
    detail: failedDetail(item.status),
    tone: toneOf(item.status),
    paths,
  };
};

const failedDetail = (status: "running" | "completed" | "failed" | "declined") =>
  Match.value(status).pipe(
    Match.when("declined", () => "declined"),
    Match.when("failed", () => "failed"),
    Match.orElse(() => "")
  );

const commandStep = (item: Extract<TurnItem, { _tag: "CommandExecution" }>): Step => ({
  kind: "step",
  label: firstLine(item.command),
  verb: item.status === "running" ? "Running" : "Ran",
  detail:
    item.status === "failed" && item.exitCode !== null
      ? `exit ${item.exitCode}`
      : failedDetail(item.status),
  tone: toneOf(item.status),
  paths: [],
});

const toolStep = (item: Extract<TurnItem, { _tag: "ToolCall" }>): Step => ({
  kind: "step",
  label: toolLabel(item),
  verb: toolParts(item).verb,
  detail: failedDetail(item.status),
  tone: toneOf(item.status),
  paths: [],
});

const planStep = (item: Extract<TurnItem, { _tag: "Plan" }>): Step => {
  const done = item.steps.filter((step) => step.status === "completed").length;

  return {
    kind: "step",
    label: "Updated the plan",
    verb: "Updated the plan",
    detail: item.steps.length === 0 ? "" : `${done} of ${item.steps.length}`,
    tone: done === item.steps.length ? "done" : "active",
    paths: [],
  };
};

type Piece =
  | {
      readonly kind: "text";
      readonly row: "reply" | "error";
      readonly text: string;
    }
  | {
      readonly kind: "steered";
      readonly text: string;
      readonly attachments: ReadonlyArray<Attachment>;
    }
  | Step
  | { readonly kind: "visualization"; readonly visualization: Visualization }
  | null;

const pieceOf = (item: TurnItem, inspectFolded: boolean): Piece =>
  Match.value(item).pipe(
    Match.tagsExhaustive({
      AssistantMessage: ({ text, folded }): Piece =>
        folded === true && !inspectFolded ? null : { kind: "text", row: "reply", text },
      UserMessage: ({ text, attachments = [] }): Piece => ({ kind: "steered", text, attachments }),
      Error: ({ message }): Piece => ({ kind: "text", row: "error", text: message }),
      // Thinking stays out of the phone's thread.
      Reasoning: (): Piece => null,
      CommandExecution: commandStep,
      FileChange: fileStep,
      ToolCall: (call): Piece => {
        if (!inspectFolded && isMessageUser(call)) {
          const text = messageText(call);

          return text === null ? null : { kind: "text", row: "reply", text };
        }

        const visualization = visualizationOf(call);

        return visualization === null ? toolStep(call) : { kind: "visualization", visualization };
      },
      Plan: planStep,
    })
  );

/** Thousands grouped as the rest of the copy is written: "1,284 files". */
const GROUPED = new Intl.NumberFormat("en-US");

const pad = (n: number) => n.toString().padStart(2, "0");

interface Placed {
  readonly id: string;
  readonly item: TurnItem | null;
  readonly piece: Exclude<Piece, null>;
}

/** An ended Turn has nothing in flight: its unfinished plan reads as done, a running call stopped. */
const settled = (piece: Piece, item: TurnItem): Piece => {
  // A Visualization still drawing when its Turn ended never arrived: no card.
  if (piece?.kind === "visualization") return piece.visualization.drawing ? null : piece;

  if (piece === null || piece.kind !== "step" || piece.tone !== "active") return piece;

  return Predicate.isTagged(item, "Plan")
    ? { ...piece, tone: "done" }
    : { ...piece, tone: "failed", detail: "stopped" };
};

/** Its items in order, then what is still live, then text streaming into no item yet. */
const placedOf = (entry: TurnEntry, inspectFolded: boolean): ReadonlyArray<Placed> => {
  const live = new Set(entry.live.map((item) => item.id));
  const items = [...entry.items, ...entry.live];

  const streamingOnly = entry.streaming
    .filter((text) => !items.some((item) => item.id === text.itemId))
    .map((text) => ({
      id: text.itemId,
      item: null,
      piece: { kind: "text", row: "reply", text: text.text } as const,
    }));

  const ended = entry.turn.status !== "working";

  return [
    ...items.flatMap((item) => {
      const view = pieceOf(item, inspectFolded);
      const piece = ended ? settled(view, item) : view;

      // A live item is still running whatever its status says: never folded.
      return piece === null ? [] : [{ id: item.id, item: live.has(item.id) ? null : item, piece }];
    }),
    ...streamingOnly,
  ];
};

/** Consecutive finished calls as runs; a lone call stays a step. */
const segments = (placed: ReadonlyArray<Placed>) => {
  const out: Array<{ readonly run: ReadonlyArray<Placed> } | { readonly one: Placed }> = [];
  let pending: Array<Placed> = [];

  const flush = () => {
    if (pending.length > 1) out.push({ run: pending });
    else pending.forEach((one) => out.push({ one }));
    pending = [];
  };

  for (const one of placed) {
    if (one.item !== null && runKind(one.item) !== null) pending.push(one);
    else {
      flush();
      out.push({ one });
    }
  }

  flush();

  return out;
};

/** The rows of one opened Turn: its prompt, then its items, each run folded unless `isOpen`. */
const openRows = (
  entry: TurnEntry,
  isOpen: (runKey: string) => boolean,
  inspectFolded = false
): ReadonlyArray<ThreadRow> => {
  const { turn } = entry;
  const rows: Array<ThreadRow> = [];
  let step = 0;
  const quiet = compactionLine(turn);
  const reported = quiet === null ? reportsLine(turn) : null;

  if (quiet !== null)
    rows.push({ kind: "quiet", key: `${turn.id}:q`, turnId: turn.id, text: quiet, ends: true });
  else if (reported !== null)
    rows.push({ kind: "quiet", key: `${turn.id}:q`, turnId: turn.id, text: reported, ends: false });
  else if (turn.prompt.trim() !== "" || turn.attachments.length > 0)
    rows.push({
      kind: "prompt",
      key: `${turn.id}:p`,
      turnId: turn.id,
      text: turn.prompt,
      attachments: turn.attachments,
      actor: turn.actor ?? null,
      commentIds: turn.commentIds ?? [],
    });

  const streamed = new Map(entry.streaming.map((live) => [live.itemId, live.text]));

  const place = ({ id, piece }: Placed, shown: boolean) => {
    if (piece.kind === "visualization") {
      rows.push({ ...piece, key: `${turn.id}:${id}`, turnId: turn.id });

      return;
    }

    if (piece.kind === "step") {
      step++;

      if (shown)
        rows.push({
          ...piece,
          key: `${turn.id}:${id}`,
          turnId: turn.id,
          index: pad(step),
          first: false,
          last: false,
        });

      return;
    }

    if (piece.kind === "steered") {
      if (piece.text.trim() !== "" || piece.attachments.length > 0)
        rows.push({ ...piece, key: `${turn.id}:${id}`, turnId: turn.id });

      return;
    }

    const text = streamed.get(id) ?? piece.text;

    if (text.trim() === "") return;
    const key = `${turn.id}:${id}`;

    rows.push(
      piece.row === "reply"
        ? { kind: "reply", key, turnId: turn.id, itemId: id, text, turn: null }
        : { kind: piece.row, key, turnId: turn.id, text }
    );
  };

  for (const segment of segments(placedOf(entry, inspectFolded))) {
    if ("one" in segment) {
      place(segment.one, true);
      continue;
    }

    const key = `${turn.id}:run:${segment.run[0]?.id ?? ""}`;
    const open = isOpen(key);
    const summary = runSummary(segment.run.flatMap(({ item }) => (item === null ? [] : [item])));
    rows.push({ kind: "run", key, turnId: turn.id, summary, open, first: false, last: false });
    segment.run.forEach((one) => place(one, open));
  }

  for (const held of entry.subagents ?? [])
    rows.push({
      kind: "subagent",
      key: `${turn.id}:subagent:${held.subagent.id}`,
      turnId: turn.id,
      subagent: subagentLine(held),
    });

  return grouped(rows);
};

const isGrouped = (row: ThreadRow | undefined) => row?.kind === "step" || row?.kind === "run";

/** Marks where each group of steps opens and closes its well. */
const grouped = (rows: ReadonlyArray<ThreadRow>): Array<ThreadRow> =>
  rows.map((row, index) =>
    row.kind === "step" || row.kind === "run"
      ? { ...row, first: !isGrouped(rows[index - 1]), last: !isGrouped(rows[index + 1]) }
      : row
  );

const plural = (count: number, one: string) =>
  `${GROUPED.format(count)} ${count === 1 ? one : `${one}s`}`;

/** How a Turn that didn't complete ended, first on its receipt. */
const ENDINGS: Readonly<Record<TurnEntry["turn"]["status"], string | null>> = {
  working: null,
  completed: null,
  interrupted: "Stopped",
  failed: "Failed",
};

/** A finished group's receipt as the Desktop App words it, leaving out what it didn't do. */
const receiptOf = (members: ReadonlyArray<TurnEntry>): string => {
  const items = members.flatMap((entry) => entry.items);
  const first = members[0]?.turn;
  const last = members.at(-1)?.turn;

  const files = new Set(
    items.flatMap((item) =>
      Predicate.isTagged(item, "FileChange") ? item.changes.map((change) => change.path) : []
    )
  ).size;

  const commands = items.filter((item) => Predicate.isTagged(item, "CommandExecution")).length;

  const took =
    first === undefined || last?.endedAt == null
      ? Number.NaN
      : Date.parse(last.endedAt) - Date.parse(first.startedAt);

  return [
    last === undefined ? null : ENDINGS[last.status],
    files === 0 ? null : plural(files, "file"),
    commands === 0 ? null : plural(commands, "command"),
    Number.isNaN(took) ? null : elapsed(took),
  ]
    .filter((part) => part !== null)
    .join(" · ");
};

/** A finished Turn's receipt as the Desktop App words it, leaving out what it didn't do. */
export const turnReceipt = (entry: TurnEntry): string => receiptOf([entry]);

/** The group's facts: numbered and timed by its opening Turn, forked from its last (as Desktop). */
const factsOf = (
  opening: TurnEntry,
  last: TurnEntry,
  members: ReadonlyArray<TurnEntry>,
  rows: ReadonlyArray<ThreadRow>
): TurnFacts => ({
  turnId: last.turn.id,
  number: opening.turn.userTurnNumber ?? opening.turn.index + 1,
  startedAt: opening.turn.startedAt,
  receipt: receiptOf(members),
  output: rows.flatMap((row) => (row.kind === "reply" ? [row.text.trim()] : [])).join("\n\n"),
});

/**
 * The group's last rows: every reply carries its facts; a Turn that was stopped or failed ends on
 * that word, as the Desktop App's does. A completed Turn ends on its last item (ENG-1660).
 */
const endWith = (
  last: TurnEntry,
  rows: ReadonlyArray<ThreadRow>,
  turn: TurnFacts
): ReadonlyArray<ThreadRow> => [
  ...rows.map((row) => (row.kind === "reply" ? { ...row, turn } : row)),
  ...boundary(last, true),
];

/**
 * A finished group of Turns (`turnGroups.ts`), each member's rows: replies carry the group's facts
 * for the Turn menu, and only the last member says how the group ended.
 */
const withEnding = (
  members: ReadonlyArray<TurnEntry>,
  rowsOf: ReadonlyArray<ReadonlyArray<ThreadRow>>
): ReadonlyArray<ReadonlyArray<ThreadRow>> => {
  const opening = members[0];
  const last = members.at(-1);

  if (opening === undefined || last === undefined) return rowsOf;

  // A working tail holds back the facts and menu; earlier endings still show.
  if (last.turn.status === "working")
    return rowsOf.map((rows, n) =>
      n === rowsOf.length - 1 ? rows : [...rows, ...boundary(members[n])]
    );
  const all = rowsOf.flat();

  // A completed Turn that showed nothing has nothing to report or offer: no lone "0s" (ENG-551).
  if (all.length === 0 && ENDINGS[last.turn.status] === null) return rowsOf;
  const turn = factsOf(opening, last, members, all);

  return rowsOf.map((rows, n) =>
    n === rowsOf.length - 1
      ? endWith(last, rows, turn)
      : [
          ...rows.map((row) => (row.kind === "reply" ? { ...row, turn } : row)),
          ...boundary(members[n]),
        ]
  );
};

/** A member that was stopped or failed says so where it ended; `ends` when it closes the group. */
const boundary = (member: TurnEntry | undefined, ends = false): ReadonlyArray<ThreadRow> => {
  const ending = member === undefined ? null : ENDINGS[member.turn.status];

  if (member === undefined || ending === null) return [];
  const { id } = member.turn;

  return [{ kind: "quiet", key: `${id}:ending`, turnId: id, text: ending, ends }];
};

export type StepRow = Extract<ThreadRow, { kind: "step" }>;

/** Every step of a Turn, folded or not, numbered as the thread numbers them. */
export const turnSteps = (entry: TurnEntry): ReadonlyArray<StepRow> =>
  openRows(entry, () => true).filter((row): row is StepRow => row.kind === "step");

const opened = new WeakMap<
  TurnEntry,
  {
    readonly runs: string;
    /** Its rows before any ending, for a group to end. */
    readonly bare: ReadonlyArray<ThreadRow>;
    /** Its rows as a Turn of its own. */
    readonly rows: ReadonlyArray<ThreadRow>;
  }
>();

/** Which of the Turn's runs are open, as a cache key. */
const openRuns = (entry: TurnEntry, expanded: ReadonlySet<string>) => {
  const prefix = `${entry.turn.id}:run:`;

  return [...expanded].filter((key) => key.startsWith(prefix)).join("\n");
};

const cachedOpen = (entry: TurnEntry, expanded: ReadonlySet<string>, inspectFolded: boolean) => {
  const runs = `${inspectFolded}:${openRuns(entry, expanded)}`;
  const held = opened.get(entry);

  if (held !== undefined && held.runs === runs) return held;
  const bare = openRows(entry, (key) => expanded.has(key), inspectFolded);

  // Idle compaction belongs to the Turn before it: no receipt or Turn menu of its own.
  const rows =
    compactionLine(entry.turn) === null ? (withEnding([entry], [bare])[0] ?? bare) : bare;

  const fresh = { runs, bare, rows };
  opened.set(entry, fresh);

  return fresh;
};

const joined = new WeakMap<
  TurnEntry,
  {
    readonly bare: ReadonlyArray<ReadonlyArray<ThreadRow>>;
    readonly rows: ReadonlyArray<ReadonlyArray<ThreadRow>>;
  }
>();

/** A group's rows, member by member; the same arrays while every member's rows are unchanged. */
const cachedGroup = (
  members: ReadonlyArray<TurnEntry>,
  expanded: ReadonlySet<string>,
  inspectFolded: boolean
) => {
  const bare = members.map((entry) => cachedOpen(entry, expanded, inspectFolded).bare);
  // SAFETY: a group is never empty (`turnGroups`).
  const opening = members[0] as TurnEntry;
  const held = joined.get(opening);

  if (held !== undefined && sameRows(held.bare, bare)) return held.rows;
  const rows = withEnding(members, bare);
  joined.set(opening, { bare, rows });

  return rows;
};

const sameRows = (
  a: ReadonlyArray<ReadonlyArray<ThreadRow>>,
  b: ReadonlyArray<ReadonlyArray<ThreadRow>>
) => a.length === b.length && a.every((rows, n) => rows === b[n]);

/**
 * Oldest first, every Turn open; a run, or a run of Watch Turns, opens when its row's key is in
 * `expanded`. Developer Mode (`unfold`) shows Watch Turns in full. A report Turn shares the
 * receipt and Turn menu of the Turn before it, as on the Desktop App (`turnGroups.ts`).
 */
export const threadRows = (
  turns: ReadonlyArray<TurnEntry>,
  expanded: ReadonlySet<string>,
  unfold = false
): ReadonlyArray<ThreadRow> => {
  const groups = turnGroups(turns);

  const rowsOf = (entry: TurnEntry, inspectFolded = unfold) => {
    const members = groups.get(entry);

    if (members === undefined || members.length < 2)
      return cachedOpen(entry, expanded, inspectFolded).rows;

    return cachedGroup(members, expanded, inspectFolded)[members.indexOf(entry)] ?? [];
  };

  return unfold ? turns.flatMap((entry) => rowsOf(entry)) : foldWatchTurns(turns, expanded, rowsOf);
};

/** Steers, then queued follow-ups, still on their way, oldest first, for the thread's foot. */
const waitingOf = (entry: OutgoingSend) =>
  Match.value(entry.status).pipe(
    Match.when("queued", (): SendWaiting => ({ kind: "queued" })),
    Match.when("failed", (): SendWaiting => ({
      kind: "failed",
      error: entry.error ?? "Didn't send",
    })),
    Match.orElse((): SendWaiting | null => null)
  );

export const outgoingRows = (
  steers: ReadonlyArray<OutgoingSteer>,
  queued: ReadonlyArray<FollowUp> = [],
  sends: ReadonlyArray<OutgoingSend> = []
): ReadonlyArray<ThreadRow> => [
  ...steers.map((entry): ThreadRow => ({
    kind: "outgoing",
    key: `out:${entry.id}`,
    turnId: entry.turnId,
    id: entry.id,
    text: entry.text,
    attachments: entry.attachments,
    failed: entry.status === "failed",
    note: entry.status === "failed" ? `${entry.error ?? "Didn't send"} · Tap to edit` : "Steering…",
  })),
  ...sends.map((entry): ThreadRow => ({
    kind: "send",
    key: `send:${entry.id}`,
    turnId: "",
    id: entry.id,
    text: entry.text,
    attachments: entry.attachments,
    waiting: waitingOf(entry),
  })),
  ...queued.map((entry, index): ThreadRow => ({
    kind: "outgoing",
    key: `queued:${index}`,
    turnId: "",
    id: `queued:${index}`,
    text: entry.text,
    attachments: entry.attachments,
    failed: false,
    note: "Queued for after this turn",
  })),
];

/** The newest ended Turn among those whose rows are on screen, for the read position. */
export const newestEndedOnScreen = (
  turns: ReadonlyArray<TurnEntry>,
  visibleTurnIds: ReadonlyArray<string>
): TurnEntry | null => {
  const ids = new Set(visibleTurnIds);
  let newest: TurnEntry | null = null;

  for (const entry of turns) {
    if (entry.turn.status !== "working" && ids.has(entry.turn.id)) newest = entry;
  }

  return newest;
};

const STATE_WORDS: Readonly<Record<SessionState, string>> = {
  starting: "Starting",
  working: "Working",
  "needs-you": "Needs you",
  idle: "Idle",
  "in-terminal": "In the terminal",
  dormant: "Dormant",
  failed: "Failed",
  limited: "At its usage limit",
  archived: "Archived",
};

/** The thread header's second line: its state, then the rest ("turn 24 · polaris"). */
export interface HeaderLine {
  readonly state: string;
  readonly rest: string;
  /** While the Host is away, when the state was last known ("11:42"); null while live. */
  readonly asOf: string | null;
}

/** "09:05": a moment in the phone's time; null when it isn't one. */
export const clockOf = (at: Date): string | null =>
  Number.isNaN(at.getTime())
    ? null
    : `${at.getHours().toString().padStart(2, "0")}:${at.getMinutes().toString().padStart(2, "0")}`;

/**
 * The thread header's second line (MX-E). While the Host is away it says when the state was last
 * known, "Working · as of 11:42", never passing the last state off as live (MX-AV, ENG-550).
 */
export const headerLine = (
  session: Pick<Session, "state" | "turnCount" | "currentUserTurn">,
  place: string | null,
  asOf: string | null = null
): HeaderLine => {
  const turn =
    session.turnCount > 0 ? `turn ${session.currentUserTurn?.number ?? session.turnCount}` : null;

  return {
    state: STATE_WORDS[session.state],
    asOf,
    rest: [asOf === null ? null : `as of ${asOf}`, turn, place]
      .filter((part) => part !== null && part !== "")
      .join(" · "),
  };
};

/** "Turn 23 · 11:42": the long-press menu's first header line, in the phone's time. */
export const turnHeading = (facts: Pick<TurnFacts, "number" | "startedAt">): string => {
  return [`Turn ${facts.number}`, clockOf(new Date(facts.startedAt))]
    .filter((part) => part !== null)
    .join(" · ");
};

/** What a step touched, after its verb: "serve.ts" of "Read serve.ts"; a command is all subject. */
export const stepSubject = (row: Pick<StepRow, "label" | "verb">): string => {
  if (row.label === row.verb) return "";

  return row.label.startsWith(`${row.verb} `) ? row.label.slice(row.verb.length + 1) : row.label;
};
