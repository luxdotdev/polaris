/**
 * Polaris-authored cards in a transcript, as the Desktop App has them (constellation/ui/cards.tsx):
 * a Lead's digest Turn is an update card, one line per notification; a worker's first Turn of its
 * Attempt is its Brief card. Pure; `TranscriptCards.tsx` renders them.
 */
import type {
  Attempt,
  AttemptState,
  ConstellationDigest,
  ConstellationNotification,
  FailureKind,
  Task,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { shortSha } from "../constellation/copy.ts";
import {
  checkOf,
  type ConstellationSource,
  TONE_OF_STATE,
  type Tone,
} from "../constellation/model.ts";
import type { DigestLedger } from "../constellation/useConstellation.ts";

/** How a span of a line reads: its colour, or mono for a sha. */
export type Look = "plain" | "subtle" | "sha" | "needs-you" | "failed" | "accepted";

export interface Span {
  readonly text: string;
  readonly look: Look;
}

export interface DigestLine {
  readonly key: string;
  /** The Task the line is about; null for the user's message. */
  readonly taskId: string | null;
  readonly glyph: Tone;
  readonly idLook: Look;
  readonly spans: ReadonlyArray<Span>;
}

export interface DigestCardModel {
  readonly name: string;
  /** "3 updates sent to the lead". */
  readonly count: string;
  readonly at: string;
  readonly lines: ReadonlyArray<DigestLine>;
}

export interface BriefCardModel {
  readonly leadTitle: string;
  readonly taskId: string;
  readonly area: string;
  /** "polaris/c/A1-task ← 46cb1be". */
  readonly branch: string;
  /** Its dependencies already accepted, for "After". */
  readonly accepted: ReadonlyArray<string>;
  readonly brief: string;
  /** Folded once the worker has claimed: the brief is behind it. */
  readonly folded: boolean;
}

export type PromptCard =
  | { readonly kind: "digest"; readonly card: DigestCardModel }
  | { readonly kind: "brief"; readonly card: BriefCardModel };

export const pluralize = (count: number, one: string) =>
  `${count} ${count === 1 ? one : `${one}s`}`;

/** "18:20" in the phone's clock. */
export const clock = (iso: string) => {
  const date = new Date(iso);

  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

const KIND_WORD: Readonly<Record<FailureKind, string>> = {
  capacity: "usage limit",
  transport: "connection",
  harness: "harness error",
  implementation: "implementation",
};

/** The digest's words for a failure: "Usage limit · resets 14:00", "failed · connection". */
export const failedText = (
  kind: FailureKind | null | undefined,
  resetsAt: string | null | undefined
) =>
  Match.value(kind ?? null).pipe(
    Match.when(null, () => "failed"),
    Match.when("capacity", () =>
      resetsAt == null
        ? "Usage limit · reset time unknown"
        : `Usage limit · resets ${clock(resetsAt)}`
    ),
    Match.orElse((k) => `failed · ${KIND_WORD[k]}`)
  );

const plain = (text: string): Span => ({ text, look: "plain" });

const subtle = (text: string): Span => ({ text, look: "subtle" });

/** An id in its Task's tone, as Desktop's ID_TONE colours it. */
const lookOf = (tone: Tone): Look =>
  Match.value(tone).pipe(
    Match.when("done", (): Look => "accepted"),
    Match.when("needs-you", (): Look => "needs-you"),
    Match.when("failed", (): Look => "failed"),
    Match.orElse((): Look => "subtle")
  );

const LOOP_LINE = {
  round: (round: number) => `round ${round} started`,
  exited: (round: number) => `exit condition met after round ${round}`,
  capped: (round: number) => `stopped at its round cap after round ${round}`,
  unchecked: (round: number) => `stopped: round ${round}'s check did not run`,
};

const SETTLED_GLYPH: Readonly<Partial<Record<AttemptState, Tone>>> = {
  accepted: "done",
  review: "review",
  failed: "failed",
};

interface Graph {
  readonly source: ConstellationSource;
  readonly proposals: ReadonlyMap<string, string>;
}

const attemptOf = ({ source }: Graph, id: string): Attempt | null =>
  source.constellation.attempts.find((a) => a.id === id) ?? null;

const taskOfAttempt = (g: Graph, attemptId: string) => attemptOf(g, attemptId)?.taskId ?? null;

const stateTone = ({ source }: Graph, taskId: string): Tone => {
  const state = source.projections.find((p) => p.taskId === taskId)?.state;

  return state === undefined ? "waiting" : TONE_OF_STATE[state];
};

const blockedSpans = (g: Graph, on: ReadonlyArray<string>, reason: string): ReadonlyArray<Span> => [
  ...(on.length === 0
    ? [plain("waiting on the lead")]
    : [
        plain("blocked by "),
        ...on.flatMap((id, n) => [
          ...(n === 0 ? [] : [plain(", ")]),
          { text: id, look: lookOf(stateTone(g, id)) },
        ]),
      ]),
  subtle(` ${reason}`),
];

const claimedSpans = (attempt: Attempt | null, state: string): ReadonlyArray<Span> => {
  const claim = attempt?.claim;

  if (state !== "review" || claim == null)
    return [plain(state === "accepted" ? "accepted" : state.replaceAll("_", " "))];

  const failed = claim.receipts.map(checkOf).filter((c) => c.result === "failed");

  return [
    plain("claimed "),
    { text: shortSha(claim.head), look: "sha" },
    ...failed.map((c): Span => ({ text: ` ✕ ${c.label}`, look: "failed" })),
    ...(claim.questions.length === 0
      ? []
      : [
          { text: ` ${pluralize(claim.questions.length, "question")}`, look: "needs-you" as const },
        ]),
  ];
};

const approvedLine = (attempt: Attempt | null) => {
  const actor = attempt?.reviewedBy;
  const name = actor != null && Predicate.isTagged(actor, "Teammate") ? actor.name : "you";

  return `approved by ${name} · the lead merges`;
};

type Line = Omit<DigestLine, "key">;

const line = (taskId: string | null, glyph: Tone, spans: ReadonlyArray<Span>): Line => ({
  taskId,
  glyph,
  idLook: "subtle",
  spans,
});

const lineOf = (g: Graph, n: ConstellationNotification): DigestLine => {
  const folded = Match.value(n.item).pipe(
    Match.tagsExhaustive({
      Blocked: ({ attemptId, on, reason }) =>
        line(taskOfAttempt(g, attemptId), "blocked", blockedSpans(g, on, reason)),
      Stopped: ({ attemptId }) =>
        line(taskOfAttempt(g, attemptId), "ended", [plain("stopped without reporting back")]),
      Settled: ({ attemptId, state, failureKind, resetsAt }): Line => ({
        taskId: taskOfAttempt(g, attemptId),
        // A failure that isn't the worker's work reads neutral (DESIGN.md, Polaris-authored cards).
        glyph:
          failureKind != null && failureKind !== "implementation"
            ? "ended"
            : (SETTLED_GLYPH[state] ?? "ended"),
        idLook: state === "accepted" ? "accepted" : "subtle",
        spans:
          state === "failed"
            ? [plain(failedText(failureKind, resetsAt))]
            : claimedSpans(attemptOf(g, attemptId), state),
      }),
      Approved: ({ attemptId }) =>
        line(taskOfAttempt(g, attemptId), "review", [plain(approvedLine(attemptOf(g, attemptId)))]),
      Question: ({ attemptId, question }): Line => ({
        ...line(taskOfAttempt(g, attemptId), "needs-you", [
          { text: `asks: ${question.text}`, look: "needs-you" },
        ]),
        idLook: "needs-you",
      }),
      Proposal: ({ attemptId, proposalId }) =>
        line(taskOfAttempt(g, attemptId), "waiting", [
          plain(`proposed “${g.proposals.get(proposalId) ?? "a task"}”`),
        ]),
      OperatorMessage: ({ text }) => line(null, "waiting", [plain(text)]),
      Loop: ({ taskId, round, outcome }) =>
        line(taskId, outcome === "capped" || outcome === "unchecked" ? "ended" : "waiting", [
          plain(LOOP_LINE[outcome](round)),
        ]),
      QuestionAnswered: ({ attemptId, text }) =>
        line(taskOfAttempt(g, attemptId), "waiting", [plain(`you answered: ${text}`)]),
    })
  );

  return { key: n.id, ...folded };
};

export const digestCard = (
  source: ConstellationSource,
  ledger: DigestLedger,
  digest: ConstellationDigest
): DigestCardModel => {
  const g = { source, proposals: ledger.proposals };

  return {
    name: source.constellation.name,
    count: `${pluralize(digest.items.length, "update")} sent to the lead`,
    at: clock(digest.at),
    lines: digest.items.map((n) => lineOf(g, n)),
  };
};

/** How the Daemon opens a digest it steers into a Working Lead (`steeredDigestPrompt`). */
export const STEERED_DIGEST_OPENING = "This update arrived during your Turn.";

/**
 * The steered digests of a Lead's transcript, by the steer row's key. Several in one Turn pair
 * in order: the n-th digest steer with the n-th steered digest. A steer whose digest hasn't
 * arrived yet stays a steer.
 */
export const steeredDigests = (
  digests: ReadonlyArray<ConstellationDigest>,
  steers: ReadonlyArray<{ readonly key: string; readonly turnId: string; readonly text: string }>
): ReadonlyMap<string, ConstellationDigest> => {
  const seen = new Map<string, number>();
  const out = new Map<string, ConstellationDigest>();

  for (const steer of steers) {
    if (!steer.text.startsWith(STEERED_DIGEST_OPENING)) continue;
    const n = seen.get(steer.turnId) ?? 0;
    seen.set(steer.turnId, n + 1);

    const landed = digests
      .filter((d) => d.steered === true && d.turnId === steer.turnId)
      .sort((a, b) => a.at.localeCompare(b.at));

    const digest = landed[n];

    if (digest !== undefined) out.set(steer.key, digest);
  }

  return out;
};

/** The worker's Attempt on this session: its latest. */
export const workerAttempt = (
  source: ConstellationSource,
  sessionId: string
): { readonly task: Task; readonly attempt: Attempt } | null => {
  const attempt = source.constellation.attempts
    .filter((a) => a.sessionId === sessionId)
    .reduce<Attempt | null>(
      (latest, a) => (latest === null || a.startedAt >= latest.startedAt ? a : latest),
      null
    );

  const task = source.constellation.tasks.find((t) => t.id === attempt?.taskId);

  return attempt === null || task === undefined ? null : { task, attempt };
};

/** A loaded Turn, as the cards read it. */
export interface CardTurn {
  readonly id: string;
  /** Its place in the session, from 0; loaded Turns are the newest, so may not start at 0. */
  readonly index: number;
  readonly startedAt: string;
  readonly prompt: string;
}

/**
 * The worker session's first Turn on or after its Attempt began: the one its brief started. Only
 * when the Turn before it is loaded too, or it is the session's first; otherwise null.
 */
export const briefTurn = (
  turns: ReadonlyArray<CardTurn>,
  attempt: Pick<Attempt, "startedAt">
): string | null => {
  const turn = turns.find((t) => t.startedAt >= attempt.startedAt);

  if (turn === undefined) return null;

  return turn.index === 0 || turns.some((t) => t.index === turn.index - 1) ? turn.id : null;
};

/** How the Daemon opens a stall audit's lines in a digest prompt (`auditLines`, stall.ts). */
const AUDIT_OPENINGS = ["Stalled: ", "Ready and unclaimed: ", "Nothing is in flight. "];

/**
 * A digest the card shows in full: it names notifications, and its prompt carries no stall audit
 * (the digest doesn't hold the audit). Otherwise its prompt or steer stays as written.
 */
export const representable = (digest: ConstellationDigest, prompt: string | undefined) =>
  digest.items.length > 0 &&
  !(prompt ?? "").split("\n").some((l) => AUDIT_OPENINGS.some((opening) => l.startsWith(opening)));

/** The Brief's fold: folded when its Claim arrives; a fold or unfold by hand stands otherwise. */
export interface BriefFold {
  readonly folded: boolean;
  readonly claimed: boolean;
}

export const briefFold = (claimed: boolean): BriefFold => ({ folded: claimed, claimed });

/** The fold once the card reads `claimed`: the same object when nothing changed. */
export const foldOnClaim = (fold: BriefFold, claimed: boolean): BriefFold =>
  claimed === fold.claimed ? fold : { folded: claimed || fold.folded, claimed };

export const briefCard = (
  source: ConstellationSource,
  task: Task,
  attempt: Attempt,
  leadTitle: string
): BriefCardModel => {
  const latest = new Map<string, Attempt>();

  for (const a of source.constellation.attempts) {
    const seen = latest.get(a.taskId);

    if (seen === undefined || a.startedAt >= seen.startedAt) latest.set(a.taskId, a);
  }

  return {
    leadTitle,
    taskId: task.id,
    area: task.area.join(", "),
    branch: `${attempt.branch} ← ${shortSha(attempt.base)}`,
    accepted: task.deps.filter((d) => latest.get(d)?.state === "accepted"),
    brief: task.brief,
    folded: attempt.claim != null,
  };
};

export interface TranscriptCards {
  /** A Turn's card in place of its prompt bubble, by Turn id. */
  readonly prompts: ReadonlyMap<string, PromptCard>;
  /** A steered digest's card in place of its steer, by the steer row's key. */
  readonly steers: ReadonlyMap<string, DigestCardModel>;
}

export const NO_CARDS: TranscriptCards = { prompts: new Map(), steers: new Map() };

export type CardsRole =
  | { readonly role: "lead" }
  | { readonly role: "worker"; readonly sessionId: string; readonly leadTitle: string };

/** Every card the transcript shows: digest Turns and steers for a Lead, the Brief for a worker. */
export const transcriptCards = (
  source: ConstellationSource,
  ledger: DigestLedger,
  as: CardsRole,
  turns: ReadonlyArray<CardTurn>,
  steers: ReadonlyArray<{ readonly key: string; readonly turnId: string; readonly text: string }>
): TranscriptCards => {
  if (as.role === "lead") {
    const prompt = new Map(turns.map((t) => [t.id, t.prompt] as const));
    const steerText = new Map(steers.map((s) => [s.key, s.text] as const));

    // Only a digest Polaris started a Turn for takes that Turn's prompt; a steered one doesn't.
    const prompts = new Map<string, PromptCard>(
      ledger.digests.flatMap((d) =>
        d.steered === true || !representable(d, prompt.get(d.turnId))
          ? []
          : [[d.turnId, { kind: "digest", card: digestCard(source, ledger, d) }] as const]
      )
    );

    const steered = new Map(
      [...steeredDigests(ledger.digests, steers)].flatMap(([key, d]) =>
        representable(d, steerText.get(key)) ? [[key, digestCard(source, ledger, d)] as const] : []
      )
    );

    return { prompts, steers: steered };
  }

  const own = workerAttempt(source, as.sessionId);
  const turn = own === null ? null : briefTurn(turns, own.attempt);

  if (own === null || turn === null) return NO_CARDS;

  return {
    prompts: new Map([
      [turn, { kind: "brief", card: briefCard(source, own.task, own.attempt, as.leadTitle) }],
    ]),
    steers: new Map(),
  };
};
