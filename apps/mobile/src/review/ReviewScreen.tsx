/**
 * A turn's Review on iPhone (Paper MX-N) for one agent session's Turn, over the Host's shared
 * connection: `ReviewView` fed by `useReview`, with Accept, Send back, "Ask {harness} to fix",
 * verdicts and questions to the reviewer sent to the Host.
 */
import {
  type Command,
  harnessEntry,
  type RiskFinding,
  type RiskSummary,
  type RiskSummaryId,
  type VerdictReason,
} from "@polaris/protocol";
import { useCallback, useSyncExternalStore } from "react";
import { awayLabel } from "../home/model/away.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useHost } from "../runtime/hosts.tsx";
import { acceptCommand, askToFixCommand, flaggedCode, verdictCommand } from "./actions.ts";
import { canAccept } from "./accept/index.ts";
import type { LineRow } from "./diffRows.ts";
import { acceptState } from "./model.ts";
import { reviewGate, type ReviewGateInput } from "./ReviewScreen/gate.ts";
import { ReviewGateScreen } from "./ReviewScreen/Gate.tsx";
import { useAsks } from "./ReviewScreen/useAsks.ts";
import { useSendBack } from "./ReviewScreen/useSendBack.ts";
import { ReviewView } from "./ReviewView.tsx";
import { diffOf } from "./ReviewView/body.ts";
import { firstFailure, reviewSlot } from "./submissions.ts";
import { useReview } from "./useReview.ts";
import { useReviewSubmissions } from "./useSubmissions.ts";

export interface ReviewScreenProps {
  readonly hostId: string;
  readonly sessionId: string;
  /** The Turn to review; null reviews the latest one that ended. */
  readonly turnId?: string | null;
  /** The Turn's Risk Summary already on the Host, followed instead of running one; key by it. */
  readonly summaryId?: RiskSummaryId | null;
  /** How far down the window this review starts: a pane's top. Default 0, the whole screen. */
  readonly windowTop?: number;
  /** The colourblind (`-cvd`) diff palette. */
  readonly colourblind?: boolean;
  readonly onBack?: () => void;
}

const noSubscribe = () => () => undefined;

/** The Host as the gate reads it: its name, Connection State and own failure; null unlinked. */
const useGateHost = (connection: HostConnection | null): ReviewGateInput["host"] => {
  const subscribe = connection?.subscribe ?? noSubscribe;
  const state = useSyncExternalStore(subscribe, () => connection?.status().state ?? null);

  const failure = useSyncExternalStore(
    subscribe,
    () => connection?.status().failure?.detail ?? null
  );

  return connection === null || state === null ? null : { name: connection.name, state, failure };
};

/** The slots whose failure Review's notice shows; Send back shows its own in the reply. */
const noticeSlots = (sessionId: string, accept: string | null, summary: RiskSummary | null) => [
  ...(accept === null ? [] : [accept]),
  ...(summary?.findings ?? []).flatMap((f) => [
    reviewSlot.fix(sessionId, f.id),
    reviewSlot.verdict(summary?.id ?? "", f.id),
  ]),
];

export const ReviewScreen = ({
  hostId,
  sessionId,
  turnId = null,
  summaryId = null,
  windowTop = 0,
  colourblind = false,
  onBack,
}: ReviewScreenProps) => {
  const connection = useHost(hostId);
  const review = useReview(connection, sessionId, turnId, summaryId);
  const { live, turn } = review;
  const session = review.session.kind === "ready" ? review.session.value.session : null;
  const summary = review.risk.kind === "ready" ? review.risk.value : null;
  const gateHost = useGateHost(connection);
  const away = gateHost === null ? null : awayLabel(gateHost.state, gateHost.name);
  const submissions = useReviewSubmissions(hostId, live, away);
  const asks = useAsks(hostId, live, gateHost, summary);

  // A failure shows from its slot, which keeps it until that action is tried again.
  const submit = useCallback(
    (slot: string, payload: string, build: (itemId: string) => Command) =>
      void submissions.submit(slot, payload, build),
    [submissions.submit]
  );

  const acceptSlot = turn === null ? null : reviewSlot.accept(sessionId, turn.id);

  const accept = acceptState({
    risk: review.risk,
    turnEnded: turn !== null && turn.status !== "working",
    accepted:
      turn !== null && session !== null && (session.acceptedThroughIndex ?? -1) >= turn.index,
    sending: acceptSlot !== null && submissions.state(acceptSlot)?.kind === "sending",
  });

  const acceptable = canAccept(accept);

  const onAccept = useCallback(() => {
    if (turn === null || acceptSlot === null || !acceptable) return;
    submit(acceptSlot, "", () => acceptCommand(sessionId, turn.id));
  }, [acceptable, acceptSlot, submit, sessionId, turn]);

  const sendBack = useSendBack(submissions.submit, sessionId, turn?.id ?? null, accept.kind);

  const onAskToFix = useCallback(
    (finding: RiskFinding, lines: ReadonlyArray<LineRow>) => {
      const code = flaggedCode(finding, lines);

      submit(reviewSlot.fix(sessionId, finding.id), code, (commentId) =>
        askToFixCommand(sessionId, finding, code, commentId)
      );
    },
    [submit, sessionId]
  );

  const onVerdict = useCallback(
    (finding: RiskFinding, reason: VerdictReason | null) => {
      if (summary === null) return;
      submit(
        reviewSlot.verdict(summary.id, finding.id),
        reason === null ? "up" : `down:${reason}`,
        (verdictId) => verdictCommand(summary.id, finding, reason, verdictId)
      );
    },
    [submit, summary]
  );

  const onAskReviewer = useCallback(
    (finding: RiskFinding, question: string) => asks.ask(finding.id, question),
    [asks.ask]
  );

  const sent = new Set(
    (summary?.findings ?? [])
      .filter((f) => submissions.state(reviewSlot.fix(sessionId, f.id))?.kind === "sent")
      .map((f) => f.id)
  );

  const notice = firstFailure(submissions.state, noticeSlots(sessionId, acceptSlot, summary));

  const gate = reviewGate({
    host: gateHost,
    session:
      review.session.kind === "ready"
        ? { kind: "ready", turnFound: turn !== null }
        : review.session,
  });

  if (gate.kind !== "ready" || turn === null)
    return (
      <ReviewGateScreen
        gate={gate.kind === "ready" ? { kind: "loading" } : gate}
        onBack={onBack}
        onRetry={() => connection?.retryNow()}
      />
    );

  return (
    <ReviewView
      scope={`${hostId}/${sessionId}`}
      turnNumber={turn.userTurnNumber ?? turn.index + 1}
      sessionTitle={session === null || session.title === "" ? "Untitled" : session.title}
      harnessName={
        session === null ? "the agent" : (harnessEntry(session.harness)?.name ?? session.harness)
      }
      diff={diffOf({ working: turn.status === "working", diff: review.diff })}
      summary={summary}
      accept={accept}
      colourblind={colourblind}
      windowTop={windowTop}
      notice={notice ?? (review.risk.kind === "failed" ? review.risk.message : null)}
      sent={sent}
      asks={asks.asks}
      askBlocked={asks.blocked}
      onBack={onBack}
      onAccept={onAccept}
      reply={sendBack.reply}
      onReply={sendBack.onReply}
      onAskToFix={onAskToFix}
      onVerdict={onVerdict}
      onAskReviewer={onAskReviewer}
    />
  );
};
