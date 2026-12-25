/**
 * The review queue (Paper MX-K, with MX-M's clean lane) as data: the turns ready to review, the
 * one most in need of you first (open Criticals, then the rest of the tally), and the clean lane.
 * Pure, so the ordering is testable.
 */
import type { ConnectionState, RiskFinding, RiskSummary } from "@polaris/protocol";
import { type FeedState, resourceOf, ResourceView } from "@polaris/view-state";
import { Match, Option } from "effect";
import { openCriticals as criticalsOf } from "../accept/confirmation.ts";
import { awayLabel } from "../../home/model/away.ts";
import { counted, grouped, shortHostName } from "../../home/model/format.ts";
import type { SessionRow } from "../../home/model/home.ts";
import {
  type AcceptState,
  acceptState,
  isDismissed,
  listedFindings,
  SEVERITIES,
  type Tally,
  tally,
} from "../model.ts";
import { firstFailure, type SubmissionState } from "../submissions.ts";
import type { Loaded } from "../useReview.ts";

const LOADING = { kind: "loading" } as const;

/** What the Host holds of a turn's Risk Summary. */
export type TurnRisk =
  | { readonly kind: "loading" }
  /** No summary is cached for the turn's head: nothing has read it yet. */
  | { readonly kind: "unreviewed" }
  | { readonly kind: "summary"; readonly summary: RiskSummary }
  | { readonly kind: "failed"; readonly message: string };

/** The reviewed turn of a ready agent session: its latest, which ended. */
export interface QueueTurn {
  readonly turnId: string;
  readonly number: number;
  /** Null until the diff's index is read. */
  readonly files: {
    readonly count: number;
    readonly added: number;
    readonly removed: number;
  } | null;
  readonly risk: TurnRisk;
}

/**
 * How far a row's Turn has been read, with its Host: Empty when the session's latest Turn hasn't
 * ended after all, so the row isn't ready to review.
 */
export type TurnRead = ResourceView<QueueTurn | null, string>;

/** A row's read as `useQueueTurns` folds it, resolved with its Host's Connection State. */
export const turnReadOf = (
  feed: FeedState<QueueTurn | null, string>,
  connection: ConnectionState | undefined
): TurnRead => resourceOf(feed, connection, { isEmpty: (turn) => turn === null });

export interface QueueItem {
  readonly row: SessionRow;
  readonly read: TurnRead;
  /** The Turn as last read; null until it has been. */
  readonly turn: QueueTurn | null;
  readonly tally: Tally;
  /** Listed findings, ranked: the hero shows the first. */
  readonly findings: ReadonlyArray<RiskFinding>;
}

export interface Queue {
  /** The hero's pages: every turn not in the clean lane, the most in need of you first. */
  readonly pages: ReadonlyArray<QueueItem>;
  /** Reviewed with no findings: accepted from the queue. */
  readonly clean: ReadonlyArray<QueueItem>;
  /** Open Criticals across the queue. */
  readonly critical: number;
  readonly total: number;
}

/** A turn read for one Turn count: a newer Turn makes it stale. */
export const turnKey = (row: SessionRow): string => `${row.key}:${row.session.turnCount}`;

const NO_FINDINGS: ReadonlyArray<RiskFinding> = [];

const summaryOf = (turn: QueueTurn | null): RiskSummary | null =>
  turn?.risk.kind === "summary" ? turn.risk.summary : null;

const lastOf = (read: TurnRead): QueueTurn | null =>
  ResourceView.$match(read, {
    Loading: () => null,
    Empty: () => null,
    Ready: ({ value }) => value,
    Failed: ({ last }) => Option.getOrNull(last) ?? null,
    Away: ({ last }) => Option.getOrNull(last) ?? null,
  });

/** A queue row; a `turn` alone reads as Ready, nothing as Loading (the dev queues). */
export const queueItem = (
  row: SessionRow,
  turn: QueueTurn | null,
  read: TurnRead = turn === null ? ResourceView.Loading() : ResourceView.Ready({ value: turn })
): QueueItem => {
  const last = turn ?? lastOf(read);
  const findings = summaryOf(last)?.findings ?? NO_FINDINGS;

  return { row, read, turn: last, tally: tally(findings), findings: listedFindings(findings) };
};

/** Open Criticals: a dismissed one stays listed but no longer asks for the confirmation. */
export const openCriticals = (item: QueueItem): number => criticalsOf(item.findings).length;

/** Read to the end with nothing listed. A summary still reading may yet find something. */
export const isClean = (item: QueueItem): boolean => {
  const summary = summaryOf(item.turn);

  return summary !== null && summary.status === "completed" && item.findings.length === 0;
};

/** Open Criticals first, then the tally from Critical down, then the newest. */
export const byNeed = (a: QueueItem, b: QueueItem): number => {
  const critical = openCriticals(b) - openCriticals(a);

  if (critical !== 0) return critical;

  for (const severity of SEVERITIES) {
    const diff = b.tally[severity] - a.tally[severity];

    if (diff !== 0) return diff;
  }

  return b.row.since - a.row.since;
};

/** A row whose read found no ended Turn isn't ready to review after all: the read wins. */
const isWaiting = (item: QueueItem) => !ResourceView.$is("Empty")(item.read);

export const buildQueue = (all: ReadonlyArray<QueueItem>): Queue => {
  const items = all.filter(isWaiting);
  const clean = items.filter(isClean).sort((a, b) => b.row.since - a.row.since);
  const pages = items.filter((item) => !isClean(item)).sort(byNeed);

  return {
    pages,
    clean,
    critical: items.reduce((n, item) => n + openCriticals(item), 0),
    total: items.length,
  };
};

/** One lane under the hero: the turns waiting behind it, or the clean ones. */
export interface QueueLane {
  readonly kind: "waiting" | "clean";
  /** "Waiting · 3", as its head reads. */
  readonly label: string;
  readonly data: ReadonlyArray<QueueItem>;
}

const LANE_LABEL: Readonly<Record<QueueLane["kind"], string>> = {
  waiting: "Waiting",
  clean: "Clean",
};

/** The lanes under the hero, in order; a lane with no turns is left out. */
export const queueLanes = (queue: Queue): ReadonlyArray<QueueLane> =>
  [
    { kind: "waiting" as const, data: queue.pages.slice(1) },
    { kind: "clean" as const, data: queue.clean },
  ].flatMap((lane) =>
    lane.data.length === 0
      ? []
      : [{ ...lane, label: `${LANE_LABEL[lane.kind]} · ${grouped(lane.data.length)}` }]
  );

/** "1 critical · 4 turns to review": the Critical part is the header's tinted half. */
export const queueSummary = (queue: Queue) => ({
  critical: queue.critical > 0 ? `${queue.critical} critical` : null,
  rest: `${counted(queue.total, "turn")} to review`,
});

/** "Needs review · 1 of 4", the hero's section header. */
export const heroKicker = (index: number, count: number): string =>
  count > 1 ? `Needs review · ${index + 1} of ${count}` : "Needs review";

const filesLabel = (turn: QueueTurn | null): string | null =>
  turn?.files == null ? null : counted(turn.files.count, "file");

const turnLabel = (item: QueueItem): string =>
  `Turn ${item.turn?.number ?? item.row.session.turnCount}`;

const parts = (...all: ReadonlyArray<string | null>) =>
  all.filter((part): part is string => part !== null).join(" · ");

/** The Host's name, unless the row already leads with it and its Connection State. */
const hostLabel = (item: QueueItem, withHost: boolean): string | null =>
  withHost && item.row.connection === "connected" ? shortHostName(item.row.hostName) : null;

/** A stale row leads with its Host's Connection State, so the label survives truncation. */
const away = (item: QueueItem, withHost: boolean): string | null =>
  awayLabel(item.row.connection, withHost ? item.row.hostName : null);

/** The hero's line in two parts, so the away state ("vega-studio reconnecting") never truncates with the rest. */
export interface HeroLine {
  readonly away: string | null;
  readonly detail: string;
}

export const heroLine = (item: QueueItem, withHost: boolean): HeroLine => ({
  away: away(item, withHost),
  detail: parts(turnLabel(item), hostLabel(item, withHost), filesLabel(item.turn)),
});

/** A well's line: "Turn 3 · 2 files · attic-rpi"; a clean one says "no findings" before the host. */
export const wellMeta = (item: QueueItem, withHost: boolean): string =>
  parts(
    away(item, withHost),
    turnLabel(item),
    filesLabel(item.turn),
    isClean(item) ? "no findings" : null,
    hostLabel(item, withHost)
  );

/** What the read says before the Risk Summary can: undefined once the Turn is read and followed. */
const readNote = (read: TurnRead): string | null | undefined =>
  ResourceView.$match(read, {
    Loading: () => "reading…",
    Empty: () => null,
    Ready: () => undefined,
    Failed: ({ last }) => (Option.isNone(last) ? "couldn’t read this turn" : "may be out of date"),
    Away: ({ connection }) => awayLabel(connection, null),
  });

/** What a well shows where its tally would be when there is none to show. */
export const riskNote = (item: QueueItem): string | null => {
  const read = readNote(item.read);

  if (read !== undefined) return read;
  const risk = item.turn?.risk;

  if (risk === undefined || risk.kind === "loading") return null;

  if (risk.kind === "unreviewed") return "not reviewed";

  if (risk.kind === "failed") return "review failed";

  if (risk.summary.status === "running") return "reviewing…";

  if (risk.summary.status === "failed") return "review failed";

  if (item.findings.length === 0) return "no findings";

  const dismissed = item.findings.filter(isDismissed).length;

  return dismissed === item.findings.length ? `${dismissed} dismissed` : null;
};

const loadedRisk = (risk: TurnRisk | undefined): Loaded<RiskSummary> =>
  Match.value(risk ?? LOADING).pipe(
    Match.discriminatorsExhaustive("kind")({
      loading: (): Loaded<RiskSummary> => LOADING,
      unreviewed: (): Loaded<RiskSummary> => ({ kind: "failed", message: "Not reviewed yet" }),
      summary: ({ summary }): Loaded<RiskSummary> => ({ kind: "ready", value: summary }),
      failed: ({ message }): Loaded<RiskSummary> => ({ kind: "failed", message }),
    })
  );

/**
 * Accept's state from the queue: the same rules as Review's, over what the queue read. A sent
 * accept reads as accepted before the Host's feed catches up, never as Accept again.
 */
export const queueAcceptState = (
  item: QueueItem,
  slot: SubmissionState["kind"] | null
): AcceptState =>
  acceptState({
    risk: loadedRisk(item.turn?.risk),
    turnEnded: true,
    accepted:
      slot === "sent" ||
      (item.row.session.acceptedThroughIndex ?? -1) >= item.row.session.turnCount - 1,
    sending: slot === "sending",
  });

/** The queue's Accept label. */
export const queueAcceptLabel = (state: AcceptState): string =>
  Match.value(state.kind).pipe(
    Match.when("accepted", () => "Accepted"),
    Match.when("sending", () => "Accepting…"),
    Match.orElse(() => "Accept")
  );

/**
 * The line under the queue's Accept: its own failure first, then an open Critical's Ask to fix,
 * which is dropped while it reads Accepting… or Accepted.
 */
export const queueAcceptNotice = (
  state: AcceptState,
  slotState: (slot: string) => SubmissionState | null,
  accept: string | null,
  fixes: ReadonlyArray<string>
): string | null => {
  const settling = state.kind === "sending" || state.kind === "accepted";

  return firstFailure(slotState, [
    ...(accept === null ? [] : [accept]),
    ...(settling ? [] : fixes),
  ]);
};

/** Why the queue is empty once read: a filter-less queue whose every row read no Turn is "none". */
export const queueEmptyOf = <E extends string>(
  empty: E | null,
  queue: Queue,
  filtered: boolean
): E | "none" | null => {
  if (empty !== null) return empty;

  return queue.total === 0 && !filtered ? "none" : null;
};
