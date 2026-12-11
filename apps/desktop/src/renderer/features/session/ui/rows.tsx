import { GrantApprovalCard } from "./GrantApprovalCard.tsx";
/**
 * The conversation's row kinds: a folded Turn, the user's prompt, an agent
 * item (the first one carries the Harness avatar), an inline approval or
 * question, how an interrupted or failed Turn ended, and background waits.
 */
import type {
  ApprovalDecision,
  ApprovalRequest,
  CelestialBody,
  SessionId,
  SessionState,
} from "@polaris/protocol";
import type { ReactNode } from "react";
import { approvalKey, hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { useShownApproval } from "../../../shell/approvalInView.ts";
import {
  ApprovalCard,
  BranchIcon,
  Button,
  ChevronDownIcon,
  ChevronRightIcon,
  cn,
  CopyIcon,
  type Harness,
  harnessHue,
  Celestial,
  PixelFailedIcon,
  PixelHandIcon,
  QuestionCard,
  Tile,
} from "@polaris/ui";
import { age } from "../../../shell/copy.ts";
import { SentAttachments } from "../../attachments/index.ts";
import {
  MESSAGE_ATTR,
  MessageComments,
  QuotedComments,
  TURN_ATTR,
  TurnAuthor,
} from "../../comments/index.ts";
import { ComputerUseApproval } from "../../computer-use/index.ts";
import { useNow } from "../../../shell/useNow.ts";
import { Decisions } from "../../../commands.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { type Row, turnReceipt, turnTime } from "../model/conversation.ts";
import { totals } from "../model/diff.ts";
import { plural } from "../model/format.ts";
import { useTurnDiff } from "../turnDiff.ts";
import { answerDecision, questionSteps, questionViews } from "../model/question.ts";
import { questionProgress, setQuestionProgress, uiKey, useSessionUi } from "../state.ts";
import type { OutboxActions } from "../outbox.ts";
import type { Entry } from "../model/runs.ts";
import { approvalAsker, approvalSession } from "../model/polarisSubagent.ts";
import type { RosterRow } from "../model/subagents.ts";
import { askingContext, SubagentApprovalTag } from "./subagentApprovalTag.tsx";
import { Trigger, Waiting } from "./background.tsx";
import { SetupCard } from "./SetupCard.tsx";
import { Command } from "./command.tsx";
import { EntryView } from "./entries.tsx";
import { ShownOutgoing, Steered } from "./outgoing.tsx";
import { ScheduledCaption } from "./scheduledCaption.tsx";
import { SentBody } from "./sentBody.tsx";
import { SessionTargetContext } from "./polarisTool/target.ts";
import { PromptMenu, TurnMenu } from "./turnMenu.tsx";
import { WatchRunRow } from "./watchRun.tsx";
import { Older } from "./older.tsx";
import { LimitCard, type UsageLimit } from "./LimitCard.tsx";
import { ComputerUseRequestCard } from "./ComputerUseRequestCard.tsx";
import { SecretCard, SettledSecretCard } from "./SecretCard.tsx";
import { DataSourceApprovalCard } from "../../data/approval/DataSourceApprovalCard.tsx";
import { offersRemember, sourceForTarget } from "../../data/approval/decide.ts";
import { useOnSharedHost } from "../../sharing/index.ts";
import { askedBy, type DataSourceTarget, dataSourceTarget } from "../../data/approval/model.ts";
import { useDataSources } from "../../data/data/hooks.tsx";
import { OriginApprovalCard } from "../../requests/approval/OriginApprovalCard.tsx";
import { dataOpeners } from "../../data/output/open.ts";
import { useWriteEntry } from "../../data/write/hooks.ts";
import type { DataWrite } from "../../data/write/model.ts";
import { WriteApprovalCard } from "../../data/write/WriteApprovalCard.tsx";
import type { WriteOutcome } from "../../../store/sessionModel.ts";
import { SourcesPill } from "./sources.tsx";
import { ReplyStatsLine } from "./replyStats.tsx";
import type { SecretOutcome } from "../model/secret.ts";
import { provideSecret } from "../secrets.ts";
import type { SessionChrome } from "../chrome.ts";

type Responded = Promise<boolean> | void; // true once sent, false when refused

export interface RowContext {
  readonly harness: Harness | null;
  /** The session's Celestial, on the agent's Turns. */
  readonly celestial: CelestialBody;
  readonly state: SessionState;
  /** The Daemon's Turn in flight, whose avatar shimmers; null between Turns. */
  readonly liveTurnId: string | null;
  readonly where: string;
  /** Opens or folds a Turn; it stays so as newer Turns arrive. */
  readonly onSetTurnOpen: (turnId: string, open: boolean) => void;
  readonly onOpenDiff: (turnId: string) => void;
  /** Opens a file in the Changes panel, from an inline edit's path. */
  readonly onOpenFile?: (path: string) => void;
  /** Opens a Subagent in Output's Subagent tab. */
  readonly onOpenSubagent: (subagentId: string, at?: "report") => void;
  readonly onRespond: (request: ApprovalRequest, decision: ApprovalDecision) => Responded;
  readonly onContinue: () => void;
  /** The session is Limited: its last Turn ends with the usage-limit card. */
  readonly limit: UsageLimit | null;
  /** Asks again for the Turns before the first one shown, after a failure. */
  readonly onLoadOlder: () => void;
  readonly onRetry: () => void;
  /** "Opus 5 · high", as the Harness names them. */
  readonly modelLabel: (model: string | null, effort: string | null) => string;
  /** A Turn is in flight that takes steers (a failed steer retries as one). */
  readonly canSteer: boolean;
  readonly outbox: Pick<OutboxActions, "retry" | "edit">;
  /** Where a folded Turn's diff comes from, for its +/− counts. */
  readonly diff: { readonly hostKey: string; readonly cwd: string; readonly sessionId: SessionId };
  /** Polaris-authored Turns and the closing row, from the session's chrome (`chrome.ts`). */
  readonly chrome: SessionChrome;
  /** The latest finished Turn: its folded row keeps its actions at rest. */
  readonly latestDoneTurnId: string | null;
  readonly onCopyTurn: (turnId: string) => void;
  /** Forks from a Turn; null when the Host or Harness can't. */
  readonly onForkTurn: ((turnId: string) => void) | null;
  /** The session's Subagents with their moons, for a Polaris Subagent's Approval tag. */
  readonly subagents?: ReadonlyArray<RosterRow>;
}

const AVATAR = "w-6 shrink-0";

/** A folded Turn's +/− from its diff, every Turn in it (cached, so reopening a session paints them at once). */
const SummaryCounts = ({
  row,
  ctx,
}: {
  row: Extract<Row, { kind: "summary" }>;
  ctx: RowContext;
}) => {
  const state = useTurnDiff(
    ctx.diff.hostKey,
    ctx.diff.cwd,
    ctx.diff.sessionId,
    { first: row.turnId, last: row.lastTurnId },
    `${row.status}:${row.lastTurnId}`
  );

  if (state.kind !== "ready" || state.files.length === 0)
    return row.files === 0 ? null : (
      <span className="text-caption text-text-subtle tabular">{plural(row.files, "file")}</span>
    );
  const sum = totals(state.files);

  return (
    <span
      className="text-code-inline tabular flex shrink-0 gap-1.5 font-mono"
      data-testid="turn-counts"
    >
      <span className="text-diff-added-text">+{sum.added}</span>
      <span className="text-diff-removed-text">−{sum.removed}</span>
    </span>
  );
};

const ACTION =
  "text-text-subtle hover:text-text-default hover:bg-fill-hover grid size-[26px] shrink-0 cursor-default place-items-center rounded-full";

/** Shown on hover or keyboard focus within the row, and always for the latest finished Turn. */
const RECEIPT_SHOWN =
  "hidden group-hover/summary:flex group-focus-within/summary:flex group-data-[rest=true]/summary:flex";

/** Copy and fork, quiet until the row is hovered or focused; the latest finished Turn keeps them. */
const SummaryActions = ({
  row,
  ctx,
  rest,
}: {
  row: Extract<Row, { kind: "summary" }>;
  ctx: RowContext;
  rest: boolean;
}) => (
  <span className={cn("flex shrink-0 items-center gap-0.5", !rest && RECEIPT_SHOWN)}>
    <TurnTime iso={row.startedAt} />
    <button
      type="button"
      aria-label={`Copy turn ${row.number} output`}
      title="Copy turn output"
      className={cn(ACTION, "ml-2")}
      onClick={() => ctx.onCopyTurn(row.turnId)}
    >
      <CopyIcon size={13} />
    </button>
    {ctx.onForkTurn === null ? null : (
      <button
        type="button"
        aria-label={`Fork from turn ${row.number}`}
        title="Fork from this turn"
        className={ACTION}
        onClick={() => ctx.onForkTurn?.(row.lastTurnId)}
      >
        <BranchIcon size={13} />
      </button>
    )}
  </span>
);

/** A folded Turn: its summary line at rest; hovered, its receipt, time and actions (Paper X-D). */
const Summary = ({ row, ctx }: { row: Extract<Row, { kind: "summary" }>; ctx: RowContext }) => {
  const receipt = row.status === "working" ? "" : turnReceipt(row);
  const rest = row.lastTurnId === ctx.latestDoneTurnId;

  return (
    <div
      className="group/summary rounded-card text-caption text-text-subtle hover:bg-fill-hover flex h-10 w-full items-center gap-3 bg-[light-dark(#00000008,#ffffff0e)] pr-4 pl-3.5"
      data-rest={rest}
      data-testid="turn-summary"
    >
      <button
        type="button"
        onClick={() => ctx.onSetTurnOpen(row.turnId, true)}
        aria-label={`Turn ${row.number}: ${row.summary}`}
        className="flex h-full min-w-0 flex-1 cursor-default items-center gap-3 text-left"
      >
        {ctx.harness === null ? null : (
          <Celestial body={ctx.celestial} harness={ctx.harness} size={16} dormant />
        )}
        <span className="text-body text-text-subtle tabular shrink-0 font-medium">
          Turn {row.number}
        </span>
        <span
          className={cn(
            "text-body text-text-subtle min-w-0 flex-1 truncate",
            receipt !== "" && "group-hover/summary:hidden group-focus-within/summary:hidden"
          )}
        >
          {row.summary}
        </span>
        {receipt === "" ? null : (
          <span
            className="text-caption text-text-subtle tabular hidden min-w-0 flex-1 truncate font-mono group-focus-within/summary:block group-hover/summary:block"
            data-testid="turn-receipt"
          >
            {receipt}
          </span>
        )}
        {row.status === "completed" ? null : <span className="shrink-0">{row.status}</span>}
        <span className="group-focus-within/summary:hidden group-hover/summary:hidden">
          <SummaryCounts row={row} ctx={ctx} />
        </span>
      </button>
      <SummaryActions row={row} ctx={ctx} rest={rest} />
      <ChevronRightIcon size={10} className="text-text-faint shrink-0" />
    </div>
  );
};

/** When the Turn started; the full date and time on hover. */
const TurnTime = ({ iso }: { iso: string }) => {
  const text = turnTime(iso, new Date());

  return text === "" ? null : (
    <time
      dateTime={iso}
      title={new Date(iso).toLocaleString()}
      className="tabular shrink-0"
      data-testid="turn-time"
    >
      {text}
    </time>
  );
};

/** Folds an open Turn to its summary; quiet until the row is hovered or focused. */
const FoldButton = ({ row, ctx }: { row: { turnId: string; number: number }; ctx: RowContext }) => (
  <button
    type="button"
    onClick={() => ctx.onSetTurnOpen(row.turnId, false)}
    aria-label={`Fold turn ${row.number}`}
    title="Fold this turn"
    className="rounded-control text-text-faint hover:text-text-subtle hover:bg-fill-hover focus-visible:text-text-subtle grid size-5 shrink-0 cursor-default place-items-center opacity-0 group-focus-within/turn:opacity-100 group-hover/turn:opacity-100 focus-visible:opacity-100"
    data-testid="turn-fold"
  >
    <ChevronDownIcon size={10} />
  </button>
);

/** Where the session's messages were sent, for their chips. */
const sentWhere = (ctx: RowContext) => ({
  hostKey: ctx.diff.hostKey,
  harness: ctx.harness,
  cwd: ctx.diff.cwd,
});

const Prompt = ({ row, ctx }: { row: Extract<Row, { kind: "prompt" }>; ctx: RowContext }) => (
  <PromptMenu text={row.text} onFold={() => ctx.onSetTurnOpen(row.turnId, false)}>
    <div className="group/turn flex flex-col items-end gap-1.5" data-testid="prompt">
      <TurnAuthor {...ctx.diff} actor={row.actor ?? null} />
      <ScheduledCaption actor={row.actor} startedAt={row.startedAt} />
      <SentAttachments hostKey={ctx.diff.hostKey} attachments={row.attachments} />
      <div className="flex w-full max-w-[400px] flex-col items-end empty:hidden">
        <QuotedComments {...ctx.diff} ids={row.commentIds ?? []} />
      </div>
      {row.shell != null ? (
        <div className="w-full max-w-[560px]" data-testid="shell-prompt">
          <Command item={row.shell} hue={ctx.harness} own />
        </div>
      ) : row.text === "" ? null : (
        <p className="rounded-card bg-fill-selected text-body text-text-strong py-row-x max-w-[340px] px-3.5 break-words whitespace-pre-wrap">
          <SentBody text={row.text} where={sentWhere(ctx)} />
        </p>
      )}
      <div className="text-caption text-text-subtle flex max-w-[340px] min-w-0 items-center gap-1.5">
        <FoldButton row={row} ctx={ctx} />
        <span className="min-w-0 truncate" data-testid="turn-model">
          {ctx.modelLabel(row.model, row.effort)}
        </span>
        <span aria-hidden="true">·</span>
        <TurnTime iso={row.startedAt} />
      </div>
    </div>
  </PromptMenu>
);

/**
 * A Turn the Harness started: what woke it, its Model and time. Inside a user's Turn it is a
 * quiet line between items; opening a Turn of its own it carries the fold control too.
 */
const TriggerRow = ({ row, ctx }: { row: Extract<Row, { kind: "trigger" }>; ctx: RowContext }) => {
  const time = turnTime(row.startedAt, new Date());
  const label = ctx.modelLabel(row.model, row.effort);

  return (
    <div className="group/turn flex items-center gap-1.5">
      <div className="min-w-0 flex-1">
        <Trigger text={row.text} model={[label, time].filter((p) => p !== "").join(" · ")} />
      </div>
      {row.opensTurn ? <FoldButton row={row} ctx={ctx} /> : null}
    </div>
  );
};

/** An item's kind, or "run" / "subagent" for those rows (tests and smoke read it). */
const entryKind = (entry: Entry) => (entry.kind === "item" ? entry.item.kind : entry.kind);

/** A reply's time, on hover, in the gutter left of it (under the avatar on a Turn's first). */
const ReplyTime = ({ row }: { row: Extract<Row, { kind: "item" }> }) =>
  row.startedAt === null || entryKind(row.entry) !== "message" ? null : (
    <span
      className={cn(
        "text-caption text-text-subtle pointer-events-none absolute -left-5 w-11 pr-2 text-right opacity-0 group-hover/item:opacity-100",
        row.lead ? "top-7" : "top-0.5"
      )}
      data-testid="reply-time"
    >
      <TurnTime iso={row.startedAt} />
    </span>
  );

/** A finished reply's ids, for selecting its text to comment on. */
const messageAttrs = (row: Extract<Row, { kind: "item" }>): Record<string, string> =>
  row.entry.kind === "item" && finishedMessage(row) !== null
    ? { [MESSAGE_ATTR]: row.entry.item.id, [TURN_ATTR]: row.partId }
    : {};

/** The row's reply text, once it has finished streaming; null for every other item. */
const finishedMessage = (row: Extract<Row, { kind: "item" }>) =>
  row.entry.kind === "item" && row.entry.item.kind === "message" && !row.entry.item.live
    ? row.entry.item.text
    : null;

const Agent = ({ row, ctx }: { row: Extract<Row, { kind: "item" }>; ctx: RowContext }) => (
  <TurnMenu
    hostKey={ctx.diff.hostKey}
    sessionId={ctx.diff.sessionId}
    turnId={row.turnId}
    message={finishedMessage(row)}
    live={row.latest && ctx.liveTurnId !== null}
    onOpenDiff={() => ctx.onOpenDiff(row.turnId)}
  >
    <div
      className="group/item relative flex gap-3"
      data-testid="turn-item"
      data-kind={entryKind(row.entry)}
    >
      <ReplyTime row={row} />
      <div className={AVATAR}>
        {row.lead && ctx.harness !== null ? (
          <Celestial
            body={ctx.celestial}
            harness={ctx.harness}
            size={24}
            working={row.partId === ctx.liveTurnId}
          />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col" {...messageAttrs(row)}>
        <SessionTargetContext.Provider value={ctx.diff}>
          <EntryView
            entry={row.entry}
            ctx={{
              hue: ctx.harness,
              onOpenDiff: () => ctx.onOpenDiff(row.turnId),
              onOpenFile: ctx.onOpenFile,
              onOpenSubagent: ctx.onOpenSubagent,
            }}
          />
        </SessionTargetContext.Provider>
        <ReplyStatsLine entry={row.entry} />
        {finishedMessage(row) === null ? null : (
          <MessageComments {...ctx.diff} messageId={messageAttrs(row)[MESSAGE_ATTR] ?? ""} />
        )}
      </div>
      {row.sources === undefined ? null : (
        <div className="shrink-0">
          <SourcesPill sources={row.sources} align="end" />
        </div>
      )}
    </div>
  </TurnMenu>
);

const KIND_WANTS: Record<Exclude<ApprovalRequest["kind"], "secret" | "computer-use">, string> = {
  grant: "wants session authority",
  command: "wants to run a command",
  "file-change": "wants to change files",
  tool: "wants to use a tool",
  question: "has a question",
  app: "wants to use an app",
  "headed-input": "needs keyboard or mouse input",
};

/** DESIGN.md Needs You: the washed header strip and numbered rows; free text goes in the composer. */
const Question = ({ request, ctx }: { request: ApprovalRequest; ctx: RowContext }) => {
  const now = useNow(60_000);
  const views = questionViews(request);
  const key = uiKey(ctx.diff.hostKey, ctx.diff.sessionId);
  const progress = questionProgress(useSessionUi(key), request);

  return (
    <QuestionCard
      key={approvalKey(request)}
      data-testid="question"
      harness={ctx.harness ?? ""}
      age={age(request.openedAt, now)}
      questions={questionSteps(views)}
      {...(progress === null ? {} : { progress })}
      onProgressChange={(next) => setQuestionProgress(key, request, next)}
      onAnswer={(picks, typed) => ctx.onRespond(request, answerDecision(views, picks, typed))}
    />
  );
};

/** A Secret Request: never approved, only answered with its value or declined (ADR 0089). */
const Secret = ({
  request,
  settled,
  ctx,
}: {
  request: ApprovalRequest;
  settled: SecretOutcome | null;
  ctx: RowContext;
}) => {
  if (settled !== null) return <SettledSecretCard request={request} outcome={settled} />;

  const target = {
    hostKey: ctx.diff.hostKey,
    sessionId: approvalSession(request, ctx.diff.sessionId),
    requestId: request.id,
  };

  return (
    <SecretCard
      key={approvalKey(request)}
      request={request}
      who={
        approvalAsker(request) ??
        (ctx.harness === null ? "The agent" : harnessHue(ctx.harness).name)
      }
      onProvide={(value) => provideSecret(target, value)}
      onDecline={() => ctx.onRespond(request, Decisions.Deny({ reason: null }))}
    />
  );
};

/** A Data Source Approval: the exact target, its scope, and the Host that remembers it. */
const DataApproval = ({
  request,
  target,
  ctx,
}: {
  request: ApprovalRequest;
  target: DataSourceTarget;
  ctx: RowContext;
}) => {
  const { hostKey, sessionId } = ctx.diff;
  const hostLabel = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.label ?? "this host");
  const title = useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.title ?? "");
  const sources = useDataSources({ hostKey, sessionId });
  const listed = sources.status === "ready" ? sources.value : [];

  return (
    <DataSourceApprovalCard
      key={approvalKey(request)}
      hostKey={hostKey}
      request={request}
      target={target}
      who={approvalAsker(request) ?? askedBy(title)}
      hostLabel={hostLabel}
      alreadyApproved={sourceForTarget(listed, target)?.access === "approved"}
    />
  );
};

/** An agent's Send to a Remote Origin: the same card Requests shows. */
const OriginApproval = ({
  request,
  target,
  ctx,
}: {
  request: ApprovalRequest;
  target: NonNullable<ApprovalRequest["origin"]>;
  ctx: RowContext;
}) => {
  const { hostKey, sessionId } = ctx.diff;
  const hostLabel = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.label ?? "this host");
  const title = useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.title ?? "");

  return (
    <OriginApprovalCard
      hostKey={hostKey}
      request={request}
      target={target}
      who={approvalAsker(request) ?? askedBy(title)}
      turn={null}
      hostLabel={hostLabel}
    />
  );
};

/** An agent's write: the dry run, before and after, and Run or Deny with a reason. */
const DataWriteApproval = ({
  request,
  write,
  wrote,
  ctx,
}: {
  request: ApprovalRequest;
  write: DataWrite;
  wrote: WriteOutcome | null;
  ctx: RowContext;
}) => {
  const { hostKey, sessionId } = ctx.diff;
  const title = useApp((s) => s.hostModels[hostKey]?.sessions.get(sessionId)?.session.title ?? "");
  const sources = useDataSources({ hostKey, sessionId });
  const listed = sources.status === "ready" ? sources.value : [];
  const entry = useWriteEntry({ hostKey, sessionId }, write, wrote?.kind === "allowed");
  const open = dataOpeners({ hostKey, sessionId }, listed, useShellActions());

  return (
    <WriteApprovalCard
      onOpenTable={() => open.approval(write, entry)}
      hostKey={hostKey}
      request={request}
      write={write}
      who={approvalAsker(request) ?? askedBy(title)}
      source={sourceForTarget(listed, write.target)}
      outcome={wrote}
      entry={entry}
    />
  );
};

/** The card's box, which ⌘⇧A looks at to answer the approval in view. */
const ShownApproval = ({ approval, children }: { approval: string; children: ReactNode }) => (
  <div ref={useShownApproval(approval)} data-approval-id={approval}>
    {children}
  </div>
);

const Approval = ({
  request,
  settled,
  wrote,
  ctx: shown,
}: {
  request: ApprovalRequest;
  settled: SecretOutcome | null;
  wrote: WriteOutcome | null;
  ctx: RowContext;
}) => {
  const ctx = askingContext(request, shown);

  if (request.kind === "secret") return <Secret request={request} settled={settled} ctx={ctx} />;

  if (request.kind === "computer-use")
    return (
      <ComputerUseRequestCard
        request={request}
        hostKey={ctx.diff.hostKey}
        harness={ctx.harness}
        onRespond={ctx.onRespond}
      />
    );

  if (request.dataWrite !== undefined)
    return (
      <DataWriteApproval request={request} write={request.dataWrite} wrote={wrote} ctx={ctx} />
    );

  if (request.kind === "question") return <Question request={request} ctx={ctx} />;
  const target = dataSourceTarget(request);

  if (target !== null) return <DataApproval request={request} target={target} ctx={ctx} />;

  if (request.origin !== undefined)
    return <OriginApproval request={request} target={request.origin} ctx={ctx} />;

  if (request.kind === "app" || request.kind === "headed-input")
    return (
      <ComputerUseApproval
        request={request}
        hostKey={ctx.diff.hostKey}
        harness={ctx.harness}
        onRespond={(decision) => ctx.onRespond(request, decision)}
      />
    );

  const wants =
    request.profileAttach === undefined
      ? KIND_WANTS[request.kind]
      : "wants to profile this Node process";

  return <CommandApproval request={request} wants={wants} ctx={ctx} />;
};

/** A command, edit or tool approval: Approve, Always here unless the Host is someone else's, Deny. */
const CommandApproval = ({
  request,
  wants,
  ctx,
}: {
  request: ApprovalRequest;
  wants: string;
  ctx: RowContext;
}) => {
  const theirs = useOnSharedHost(ctx.diff.hostKey);

  const who =
    approvalAsker(request) ?? (ctx.harness === null ? "The agent" : harnessHue(ctx.harness).name);

  const respond = (decision: ApprovalDecision) => ctx.onRespond(request, decision);

  if (request.grant !== undefined)
    return <GrantApprovalCard request={request} onRespond={respond} theirs={theirs} />;

  return (
    <div className="rounded-card border-hairline bg-surface-raised border" data-testid="approval">
      {ctx.harness === null ? (
        <p className="text-caption text-needs-you p-3.5">{request.title}</p>
      ) : (
        <ApprovalCard
          harness={ctx.harness}
          title={request.title}
          summary={`${who} ${wants}`}
          command={request.detail ?? request.title}
          where={ctx.where}
          onApprove={() => respond(Decisions.Allow({ remember: false }))}
          {...(offersRemember(request, theirs)
            ? { onAlwaysAllow: () => void respond(Decisions.Allow({ remember: true })) }
            : {})}
          onDeny={() => respond(Decisions.Deny({ reason: null }))}
        />
      )}
    </div>
  );
};

const Ending = ({ row, ctx }: { row: Extract<Row, { kind: "ending" }>; ctx: RowContext }) =>
  row.canContinue && ctx.limit !== null ? (
    <LimitCard
      harness={ctx.harness}
      number={row.number}
      limit={ctx.limit}
      onContinue={ctx.onContinue}
    />
  ) : (
    <InterruptedOrFailed row={row} ctx={ctx} />
  );

const InterruptedOrFailed = ({
  row,
  ctx,
}: {
  row: Extract<Row, { kind: "ending" }>;
  ctx: RowContext;
}) => (
  <div className="flex items-center gap-3" data-testid="turn-ending">
    <div className={cn(AVATAR, "flex justify-center")}>
      {row.status === "failed" ? <PixelFailedIcon size={14} className="text-failed" /> : null}
      {row.canContinue ? (
        <Tile hue="needs-you" size={24}>
          <PixelHandIcon size={14} className="text-needs-you" />
        </Tile>
      ) : null}
    </div>
    <p className="text-body text-text-subtle flex-1">
      {row.status === "failed"
        ? `Turn ${row.number} failed`
        : `Turn ${row.number} was interrupted${row.canContinue ? " when Polaris stopped" : ""}`}
    </p>
    {row.canContinue ? (
      <Button variant="secondary" onClick={ctx.onContinue}>
        Continue
      </Button>
    ) : null}
    {row.canRetry ? (
      <Button variant="secondary" onClick={ctx.onRetry}>
        Retry
      </Button>
    ) : null}
  </div>
);

/** A folded Turn: its summary row, or the Polaris card (a digest, a brief) folded. */
const FoldedTurn = ({ row, ctx }: { row: Extract<Row, { kind: "summary" }>; ctx: RowContext }) =>
  ctx.chrome.promptCard?.({
    turnId: row.turnId,
    folded: true,
    canFold: true,
    onToggle: () => ctx.onSetTurnOpen(row.turnId, true),
  }) ?? <Summary row={row} ctx={ctx} />;

/** One row, by kind. */
export const ConversationRow = ({ row, ctx }: { row: Row; ctx: RowContext }) => {
  switch (row.kind) {
    case "setup":
      return <SetupCard setup={row.setup} />;
    case "older":
      return <Older row={row} onRetry={ctx.onLoadOlder} />;
    case "summary":
      return <FoldedTurn row={row} ctx={ctx} />;
    case "prompt":
      return (
        ctx.chrome.promptCard?.({
          turnId: row.turnId,
          folded: false,
          canFold: true,
          onToggle: () => ctx.onSetTurnOpen(row.turnId, false),
        }) ?? <Prompt row={row} ctx={ctx} />
      );
    case "trigger":
      return <TriggerRow row={row} ctx={ctx} />;
    case "watch":
      return <WatchRunRow row={row} onToggle={(open) => ctx.onSetTurnOpen(row.key, open)} />;
    case "waiting":
      return (
        <Waiting waiting={row.waiting} harness={ctx.harness} onOpenSubagent={ctx.onOpenSubagent} />
      );
    case "trailer":
      return ctx.chrome.trailer ?? null;
    case "item":
      return row.entry.kind === "item" && row.entry.item.kind === "user" ? (
        (ctx.chrome.steerCard?.({
          turnId: row.partId,
          itemId: row.entry.item.id,
          text: row.entry.item.text,
        }) ?? (
          <Steered
            text={row.entry.item.text}
            where={sentWhere(ctx)}
            above={
              <SentAttachments
                hostKey={ctx.diff.hostKey}
                attachments={row.entry.item.attachments}
              />
            }
            time={row.startedAt === null ? null : <TurnTime iso={row.startedAt} />}
          />
        ))
      ) : (
        <Agent row={row} ctx={ctx} />
      );
    case "outgoing":
      return (
        <ShownOutgoing
          entry={row.entry}
          where={sentWhere(ctx)}
          canSteer={ctx.canSteer}
          onRetry={() => ctx.outbox.retry(row.entry.id)}
          onEdit={() => ctx.outbox.edit(row.entry.id)}
          sessionUiKey={uiKey(ctx.diff.hostKey, ctx.diff.sessionId)}
        />
      );
    case "approval":
      return (
        <ShownApproval approval={hostApprovalKey(ctx.diff.hostKey, row.request)}>
          <SubagentApprovalTag request={row.request} roster={ctx.subagents} harness={ctx.harness}>
            <Approval request={row.request} settled={row.settled} wrote={row.wrote} ctx={ctx} />
          </SubagentApprovalTag>
        </ShownApproval>
      );
    case "ending":
      return <Ending row={row} ctx={ctx} />;
  }
};
