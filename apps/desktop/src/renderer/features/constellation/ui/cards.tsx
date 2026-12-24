/**
 * Polaris-authored cards (DESIGN.md): what Polaris puts into a Turn is a row-radius card on
 * surface-raised with the Constellation mark, never the user's prompt bubble.
 */
import type { AttemptState } from "@polaris/protocol";
import { ChevronDownIcon, ChevronRightIcon, cn } from "@polaris/ui";
import { Match } from "effect";
import { Fragment, type ReactNode } from "react";
import {
  type AttemptData,
  claimGlance,
  clock,
  type ConstellationRecord,
  type Digest,
  type DigestFold,
  digestStalls,
  type Facts,
  LANE_MAX,
  laneWidth,
  failedText,
  neutralFailure,
  type NotificationData,
  pluralize,
  shortSha,
  type TaskData,
  type TaskGlyphKind,
  toneOf,
} from "../model/index.ts";
import { approvedLine } from "../model/reviewer.ts";
import { ConstellationMark, TaskGlyph } from "./glyphs.tsx";
import { IdLane, LaneSpacer, laneStyle } from "./lane.tsx";
import { ID_TONE } from "./rows.tsx";
import { Checks } from "./strip.tsx";

const CARD = "rounded-row border-hairline bg-surface-raised border";

const CardHead = ({ title, aside }: { readonly title: ReactNode; readonly aside?: ReactNode }) => (
  <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
    <ConstellationMark size={14} />
    <span className="text-label text-text-strong min-w-0 truncate">{title}</span>
    <span className="flex-1" />
    {aside === undefined ? null : (
      <span className="text-caption text-text-subtle shrink-0">{aside}</span>
    )}
  </div>
);

const Fact = ({ label, children }: { readonly label: string; readonly children: ReactNode }) => (
  <div className="flex gap-3">
    <dt className="text-caption text-text-subtle w-14 shrink-0 leading-5">{label}</dt>
    <dd className="text-body text-text-default min-w-0 leading-5">{children}</dd>
  </div>
);

export interface BriefCardProps {
  readonly leadTitle: string;
  readonly task: TaskData;
  readonly attempt: AttemptData;
  /** Accepted deps, for "After". */
  readonly accepted: ReadonlyArray<string>;
  readonly folded: boolean;
  readonly onToggle: () => void;
}

/** A worker's brief: "Brief from {lead}", the Task, Area, branch and base, accepted deps, text. */
export const BriefCard = ({
  leadTitle,
  task,
  attempt,
  accepted,
  folded,
  onToggle,
}: BriefCardProps) => {
  const area = task.area.join(", ");

  if (folded)
    return (
      <button
        type="button"
        onClick={onToggle}
        className={cn(CARD, "flex h-10 w-full cursor-default items-center gap-2 px-3.5 text-left")}
        data-testid="brief-card"
      >
        <ConstellationMark size={14} />
        <span className="text-label text-text-strong shrink-0">Brief from {leadTitle}</span>
        <span className="text-caption text-text-subtle min-w-0 truncate">
          · task {task.id}
          {area === "" ? "" : ` · ${area}`}
        </span>
        <span className="flex-1" />
        <ChevronRightIcon size={10} className="text-text-faint" />
      </button>
    );

  return (
    <div className={CARD} data-testid="brief-card">
      <CardHead title={`Brief from ${leadTitle}`} aside={`Task ${task.id}`} />
      <dl className="flex flex-col gap-0.5 px-3.5 pb-2">
        {area === "" ? null : (
          <Fact label="Area">
            <span className="text-code-inline font-mono">{area}</span>
          </Fact>
        )}
        <Fact label="Branch">
          <span className="text-code-inline font-mono">
            {attempt.branch} ← {shortSha(attempt.base)}
          </span>
        </Fact>
        {accepted.length === 0 ? null : (
          <Fact label="After">
            <span className="flex items-center gap-1.5">
              <span className="bg-accepted size-[7px] rounded-full" />
              {accepted.join(", ")} accepted
            </span>
          </Fact>
        )}
      </dl>
      <p className="text-body text-text-default px-3.5 pb-3.5 whitespace-pre-wrap">{task.brief}</p>
    </div>
  );
};

interface DigestLine {
  readonly key: string;
  readonly task: TaskData | null;
  readonly glyph: Parameters<typeof TaskGlyph>[0]["glyph"];
  readonly tone: string;
  readonly body: ReactNode;
}

const SETTLED_GLYPH: Readonly<Partial<Record<AttemptState, TaskGlyphKind>>> = {
  accepted: "accepted",
  review: "review",
  failed: "failed",
};

const attemptOf = (r: ConstellationRecord, id: string) =>
  r.constellation.attempts.find((a) => a.id === id) ?? null;

const settledLine = (r: ConstellationRecord, attemptId: string, state: string, facts: Facts) => {
  const a = attemptOf(r, attemptId);
  const claim = a?.claim;

  if (state === "review" && claim != null) {
    const g = claimGlance(claim, facts);

    return (
      <>
        <span className="whitespace-nowrap">
          claimed{" "}
          <span className="text-code-inline text-text-subtle font-mono">{shortSha(g.head)}</span>
        </span>
        <Checks checks={g.checks.filter((c) => c.ok === false)} />
        {g.questions === 0 ? null : (
          <span className="text-needs-you-text whitespace-nowrap">
            {pluralize(g.questions, "question")}
          </span>
        )}
      </>
    );
  }

  return <>{state === "accepted" ? "accepted" : state.replaceAll("_", " ")}</>;
};

/** "blocked by F1b" with each id in its state's tone, or "waiting on the lead"; the reason. */
const BlockedBody = ({
  record,
  on,
  reason,
}: {
  readonly record: ConstellationRecord;
  readonly on: ReadonlyArray<string>;
  readonly reason: string;
}) => {
  const state = (id: string) => record.projections.find((p) => p.taskId === id)?.state ?? "waiting";

  return (
    <>
      {on.length === 0 ? (
        <span className="shrink-0">waiting on the lead</span>
      ) : (
        <span className="shrink-0">
          blocked by{" "}
          {on.map((id, n) => (
            <Fragment key={id}>
              {n === 0 ? null : ", "}
              <span className={cn("text-code-inline font-mono", ID_TONE[toneOf(state(id))])}>
                {id}
              </span>
            </Fragment>
          ))}
        </span>
      )}
      <span className="text-text-subtle max-w-full min-w-0 truncate">{reason}</span>
    </>
  );
};

/** What a Loop did after a Round, as the digest says it. */
const LOOP_LINE = {
  round: (round: number) => `round ${round} started`,
  exited: (round: number) => `exit condition met after round ${round}`,
  capped: (round: number) => `stopped at its round cap after round ${round}`,
  unchecked: (round: number) => `stopped: round ${round}'s check did not run`,
};

const lineOf = (r: ConstellationRecord, n: NotificationData, facts: Facts): DigestLine => {
  const task = (id: string | null) =>
    r.constellation.tasks.find((t) => t.id === (id === null ? null : attemptOf(r, id)?.taskId)) ??
    null;

  return Match.value(n.item).pipe(
    Match.tagsExhaustive({
      Blocked: ({ attemptId, on, reason }): DigestLine => ({
        key: n.id,
        task: task(attemptId),
        glyph: "blocked",
        tone: "text-text-subtle",
        body: <BlockedBody record={r} on={on} reason={reason} />,
      }),
      Stopped: ({ attemptId }): DigestLine => ({
        key: n.id,
        task: task(attemptId),
        glyph: "stopped",
        tone: "text-text-subtle",
        body: "stopped without reporting back",
      }),
      Settled: ({ attemptId, state, failureKind, resetsAt }): DigestLine => ({
        key: n.id,
        task: task(attemptId),
        // A failure that isn't the worker's work reads neutral (DESIGN.md, Polaris-authored cards).
        glyph: neutralFailure(failureKind) ? "stopped" : (SETTLED_GLYPH[state] ?? "stopped"),
        tone: state === "accepted" ? "text-accepted-text" : "text-text-subtle",
        body:
          state === "failed"
            ? failedText(failureKind, resetsAt)
            : settledLine(r, attemptId, state, facts),
      }),
      // The user's verdict isn't accepted work yet (rule/constellation-colour): neutral.
      Approved: ({ attemptId }): DigestLine => ({
        key: n.id,
        task: task(attemptId),
        glyph: "review",
        tone: "text-text-subtle",
        body: approvedLine(attemptOf(r, attemptId)),
      }),
      Question: ({ attemptId, question }): DigestLine => ({
        key: n.id,
        task: task(attemptId),
        glyph: "needs-you",
        tone: "text-needs-you-text",
        body: <span className="max-w-full min-w-0 truncate">asks: {question.text}</span>,
      }),
      Proposal: ({ attemptId, proposalId }): DigestLine => ({
        key: n.id,
        task: task(attemptId),
        glyph: "future",
        tone: "text-text-subtle",
        body: `proposed “${r.proposals.find((p) => p.proposalId === proposalId)?.task.title ?? "a task"}”`,
      }),
      OperatorMessage: ({ text }): DigestLine => ({
        key: n.id,
        task: null,
        glyph: "waiting",
        tone: "text-text-subtle",
        body: <span className="max-w-full min-w-0 truncate">{text}</span>,
      }),
      // A Loop's Round is not accepted work (rule/constellation-colour): neutral.
      Loop: ({ taskId, round, outcome }): DigestLine => ({
        key: n.id,
        task: r.constellation.tasks.find((t) => t.id === taskId) ?? null,
        glyph: outcome === "capped" || outcome === "unchecked" ? "stopped" : "waiting",
        tone: "text-text-subtle",
        body: LOOP_LINE[outcome](round),
      }),
      // An answer isn't accepted work (rule/constellation-colour): a neutral glyph.
      QuestionAnswered: ({ attemptId, text }): DigestLine => ({
        key: n.id,
        task: task(attemptId),
        glyph: "waiting",
        tone: "text-text-subtle",
        body: <span className="max-w-full min-w-0 truncate">you answered: {text}</span>,
      }),
    })
  );
};

/** The digest's rows: its notifications, then what its stall audit found, in `text-subtle`. */
const linesOf = (
  r: ConstellationRecord,
  digest: Digest,
  facts: Facts
): ReadonlyArray<DigestLine> => [
  ...digest.items.map((n) => lineOf(r, n, facts)),
  ...digestStalls(r, digest).map(({ key, taskId, text }): DigestLine => ({
    key,
    task: r.constellation.tasks.find((t) => t.id === taskId) ?? null,
    glyph: "waiting",
    tone: "text-text-subtle",
    body: <span className="text-text-subtle">{text}</span>,
  })),
];

/** "3 updates": every row of the card, the stall audit's too. */
const updates = (record: ConstellationRecord, digest: Digest) =>
  pluralize(digest.items.length + digestStalls(record, digest).length, "update");

export interface DigestCardProps {
  readonly record: ConstellationRecord;
  readonly digest: Digest;
  readonly facts: Facts;
  /** The Turn is folded: one line with the Lead's reply, which unfolds it. */
  readonly folded: boolean;
  /** Folds or unfolds the Turn; null when the conversation says it can't fold. */
  readonly onToggle: (() => void) | null;
  readonly fold: DigestFold | null;
}

/** A folded digest Turn, like any folded Turn: its number, the updates, the Lead's reply. */
const FoldedDigest = ({ record, digest, onToggle, fold }: DigestCardProps) => (
  <button
    type="button"
    onClick={onToggle ?? undefined}
    aria-expanded={false}
    aria-label={`Turn ${fold?.number ?? ""}: ${updates(record, digest)} from ${record.constellation.name}`}
    className={cn(
      CARD,
      "hover:bg-fill-hover flex h-10 w-full cursor-default items-center gap-2 px-3.5 text-left"
    )}
    data-testid="digest-card"
    data-folded=""
  >
    <ConstellationMark size={14} />
    {fold === null ? null : (
      <span className="text-caption text-text-subtle tabular shrink-0 font-medium">
        Turn {fold.number}
      </span>
    )}
    <span className="text-label text-text-strong shrink-0">{updates(record, digest)}</span>
    <span className="text-body text-text-subtle min-w-0 flex-1 truncate">{fold?.reply ?? ""}</span>
    <span className="text-caption text-text-subtle tabular shrink-0">{clock(digest.at)}</span>
    <ChevronRightIcon size={10} className="text-text-faint shrink-0" />
  </button>
);

/** A Lead's digest Turn: one row per settle or question, each with its glyph and coloured id. */
export const DigestCard = (props: DigestCardProps) => {
  const { record, digest, facts, folded, onToggle } = props;

  if (folded) return <FoldedDigest {...props} />;

  const lines = linesOf(record, digest, facts);
  const ids = lines.flatMap((l) => (l.task === null ? [] : [l.task.id]));

  const title = (
    <>
      {record.constellation.name}
      <span className="text-text-subtle font-normal">
        {" "}
        · {updates(record, digest)} sent to the lead
      </span>
    </>
  );

  return (
    <div className={CARD} data-testid="digest-card">
      {onToggle === null ? (
        <CardHead title={title} aside={clock(digest.at)} />
      ) : (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded
          className="block w-full cursor-default text-left"
          data-testid="digest-fold"
        >
          <CardHead
            title={title}
            aside={
              <span className="flex items-center gap-2">
                {clock(digest.at)}
                <ChevronDownIcon size={10} className="text-text-faint" />
              </span>
            }
          />
        </button>
      )}
      <ul className="flex flex-col pb-2" style={laneStyle(laneWidth(ids, LANE_MAX.digest))}>
        {lines.map((line) => (
          <li
            key={line.key}
            className="text-body text-text-default flex min-h-7 items-start gap-3 px-3.5 py-1"
          >
            <span className="flex h-5 shrink-0 items-center">
              <TaskGlyph glyph={line.glyph} harness={null} size={14} />
            </span>
            {line.task === null ? (
              <LaneSpacer />
            ) : (
              <IdLane id={line.task.id} max={LANE_MAX.digest} className={line.tone} />
            )}
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
              {line.body}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};
