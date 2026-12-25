/**
 * One Task in the preview (MC4-C2): its Claim with checks, then Approve / Send back / Open in
 * Review through the tab's own review commands; a worker's approval or question is answered here.
 */
import { shortcutLabel } from "../../../../../shared/chord.ts";
import { useMemo, useState } from "react";
import { openSessionReview } from "../../../../routes/review.ts";
import { useApp, useShellActions } from "../../../../shell/hooks.ts";
import { hostKeyOf } from "../../../../store/store.ts";
import { useFacts, useLeadBranch } from "../../../constellation/hooks.ts";
import type {
  AttemptData,
  ConstellationView,
  ReceiptView,
} from "../../../constellation/model/index.ts";
import { approveClaim, placeOf } from "../../../constellation/ui/claimActions.ts";
import { SendBack } from "../../../constellation/ui/claim.tsx";
import { Question, useForgetClosedQuestions } from "../../../constellation/ui/questions.tsx";
import { CheckMark } from "../../../constellation/ui/strip.tsx";
import { recordOf } from "../../constellation/rail.ts";
import { usePreviewPrimary } from "./keys.ts";
import { useHostSessions, useLeadView } from "./lead.tsx";
import { type TaskPreview, taskPreview } from "./model.ts";
import { Action, Actions, Kicker, Meta, Well } from "./parts.tsx";
import { useWaiting, WaitingCard } from "./session.tsx";

/** Which Task the preview shows: a worker nested under its Lead, or the drill-in's focused row. */
export interface TaskTarget {
  /** The Lead's Host, where the Constellation lives. */
  readonly hostKey: string;
  readonly constellationId: string;
  readonly taskId: string;
}

const Check = ({ check }: { readonly check: ReceiptView }) => (
  <li className="gap-gap flex h-6 items-center font-mono text-[12px]">
    <CheckMark check={check} />
    <span className="text-text-default min-w-0 flex-1 truncate">
      {check.command ?? check.label}
    </span>
    <span
      className="text-text-subtle max-w-1/2 shrink-0 truncate"
      title={check.ranOn?.directory ?? undefined}
    >
      {check.ranOn?.caption ?? check.tier}
      {check.exitCode === null ? "" : ` · exit ${check.exitCode}`}
    </span>
  </li>
);

const ClaimWell = ({ preview }: { readonly preview: TaskPreview }) => (
  <Well testId="task-preview-claim">
    {preview.checks.length === 0 ? (
      <p className="text-body text-text-subtle">No checks reported</p>
    ) : (
      <ul className="flex flex-col">
        {preview.checks.map((c, n) => (
          <Check key={`${c.label}${n}`} check={c} />
        ))}
      </ul>
    )}
    {preview.notDone.length === 0 ? null : (
      <p className="text-text-subtle font-mono text-[12px]">
        {preview.notDone.length === 1
          ? `1 not done: ${preview.notDone[0]}`
          : `${preview.notDone.length} not done: ${preview.notDone.join("; ")}`}
      </p>
    )}
  </Well>
);

const TaskHead = ({ preview }: { readonly preview: TaskPreview }) => (
  <div className="flex flex-col gap-1.5">
    <Kicker needsYou={preview.row.look.bucket === "needs-you"}>{preview.kicker}</Kicker>
    <h3 className="text-label text-text-strong gap-gap flex min-w-0 items-baseline">
      <span className="text-text-subtle shrink-0 font-mono text-[12px]">{preview.row.task.id}</span>
      <span className="min-w-0 truncate">{preview.row.task.title}</span>
    </h3>
    {preview.meta === "" ? null : <Meta>{preview.meta}</Meta>}
  </div>
);

const Approved = ({ approved }: { readonly approved: boolean }) =>
  approved ? (
    <p className="text-body text-text-subtle" data-testid="task-approved">
      You approved · the lead merges
    </p>
  ) : null;

const HandedReason = ({ reason }: { readonly reason: string | null }) =>
  reason === null ? null : (
    <div className="flex flex-col gap-1.5">
      <Kicker>The lead handed it up</Kicker>
      <p className="text-body text-text-default [overflow-wrap:anywhere]">{reason}</p>
    </div>
  );

/** The worker's own Host: an Attempt may run on another Host than its Lead. */
const useWorkerHost = (attempt: AttemptData | null) =>
  useApp((s) => (attempt === null ? null : hostKeyOf(s.hosts, attempt.hostId)));

export interface TaskPreviewProps {
  readonly target: TaskTarget;
  readonly onClose: () => void;
}

const Loaded = ({
  target,
  view,
  onClose,
}: TaskPreviewProps & { readonly view: ConstellationView }) => {
  const record = useMemo(() => recordOf(view), [view]);
  const sessions = useHostSessions(target.hostKey);
  const facts = useFacts(record);

  useForgetClosedQuestions(target.hostKey, record);

  const preview = useMemo(
    () => taskPreview(view, sessions, target.taskId, facts),
    [view, sessions, target.taskId, facts]
  );

  const attempt = preview?.attempt ?? null;
  const claim = attempt?.claim ?? null;
  const workerHost = useWorkerHost(attempt);
  const waiting = useWaiting(workerHost, attempt?.sessionId ?? null);
  const leadBranch = useLeadBranch(target.hostKey, view.constellation.leadSessionId);
  const actions = useShellActions();
  const [sendingBack, setSendingBack] = useState(false);
  const review = preview?.actions === "review" && attempt !== null && claim !== null;
  const canApprove = review && attempt.approvedByUserAt == null;

  const approve = () => {
    if (attempt !== null)
      void approveClaim(target.hostKey, record, attempt, placeOf(attempt, leadBranch));
  };

  const openInReview = () => {
    if (attempt === null || workerHost === null) return;
    onClose();
    openSessionReview(actions, workerHost, attempt.sessionId);
  };

  usePreviewPrimary(canApprove ? approve : null);

  if (preview === null) return null;
  const { row } = preview;

  return (
    <div className="p-panel gap-panel flex flex-col" data-testid="task-preview">
      <TaskHead preview={preview} />
      {waiting === null ? null : <WaitingCard item={waiting} onClose={onClose} />}
      {preview.question === null ? null : (
        <Question
          hostKey={target.hostKey}
          constellationId={view.constellation.id}
          asked={preview.question}
        />
      )}
      {claim === null ? null : <ClaimWell preview={preview} />}
      <HandedReason reason={preview.reason} />
      <Approved approved={preview.approved} />
      {review && sendingBack ? (
        <div
          className="rounded-row border-hairline bg-surface-raised border pt-3"
          data-testid="task-send-back-form"
        >
          <SendBack
            hostKey={target.hostKey}
            record={record}
            task={row.task}
            attempt={attempt}
            claim={claim}
            mode="send-back"
            onMode={() => undefined}
            onClose={() => setSendingBack(false)}
            onOpenInReview={openInReview}
            place={placeOf(attempt, leadBranch)}
          />
        </div>
      ) : (
        <Actions>
          {canApprove ? (
            <Action
              primary
              label="Approve"
              keys={shortcutLabel("CmdOrCtrl+Enter")}
              onClick={approve}
              testId="task-approve"
            />
          ) : null}
          {review ? (
            <Action
              label="Send back…"
              onClick={() => setSendingBack(true)}
              testId="task-send-back"
            />
          ) : null}
          {attempt === null ? null : <Action label="Open in Review" onClick={openInReview} />}
        </Actions>
      )}
    </div>
  );
};

export const TaskPreviewPane = (props: TaskPreviewProps) => {
  const view = useLeadView(props.target.hostKey, props.target.constellationId);

  const { hostKey, constellationId, taskId } = props.target;

  return view === null ? null : (
    <Loaded key={`${hostKey}\u0000${constellationId}\u0000${taskId}`} {...props} view={view} />
  );
};
