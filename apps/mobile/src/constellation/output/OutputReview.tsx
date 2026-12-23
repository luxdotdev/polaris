/**
 * The Output's Review tab over a Host (ENG-1680): the latest ended Turn's review in the pane,
 * following the Risk Summary the Host already has. It starts one only when the user asks.
 */
import type { Turn } from "@polaris/protocol";
import { type Answered, answered, answerFor } from "@polaris/view-state";
import { Effect, Option } from "effect";
import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import {
  isReviewed,
  type SummarizedTurn,
  summaryCommit,
  turnSummary,
} from "../../duo/turnSummary.ts";
import { useSessionContext } from "../../duo/useSessionContext.ts";
import { useShownConnection } from "../../duo/useShownConnection.ts";
import { ReviewScreen } from "../../review/ReviewScreen.tsx";
import { reviewedTurn } from "../../review/useReview.ts";
import type { LiveHost } from "../../runtime/hostConnection.ts";
import { useHost } from "../../runtime/hosts.tsx";
import { ReviewGate } from "./ReviewGate.tsx";
import type { SummaryRead } from "./reviewShown.ts";

/** What a read was for: a Turn's after-checkpoint in its Workspace. */
interface SummaryInput {
  readonly turnId: string;
  readonly repo: string;
  readonly head: string;
}

/** A read that fails counts as none: the user can still start the review, which says what broke. */
const readSummary = (
  live: LiveHost,
  repo: string,
  turn: SummarizedTurn
): Effect.Effect<SummaryRead> =>
  live.capabilities.includes("review.latest-summary")
    ? turnSummary((ref) => live.client["review.riskSummary"]({ ref }), repo, turn).pipe(
        Effect.map((summary) =>
          summary !== null && isReviewed(summary) ? { summaryId: summary.id } : "none"
        ),
        Effect.orElseSucceed(() => "none" as const)
      )
    : Effect.succeed("none");

const useSummaryRead = (
  live: LiveHost | null,
  repo: string | null,
  turn: Turn | null
): SummaryRead => {
  // Kept with the Turn it was for, so another Turn's summary never shows under this one.
  const [read, setRead] = useState<Answered<SummaryInput, SummaryRead> | null>(null);
  const turnId = turn?.id ?? null;
  const sessionId = turn?.sessionId ?? null;
  const head = summaryCommit(turn);

  useEffect(() => {
    if (live === null || turnId === null || sessionId === null || repo === null || head === null)
      return;
    const asked = { id: turnId, sessionId, checkpointAfterCommit: head };
    let current = true;

    void Effect.runPromise(readSummary(live, repo, asked)).then((next) => {
      if (current) setRead(answered({ turnId, repo, head }, next));
    });

    return () => {
      current = false;
    };
  }, [live, turnId, sessionId, repo, head]);

  return turnId === null || repo === null || head === null
    ? "pending"
    : Option.getOrElse(answerFor(read, { turnId, repo, head }), () => "pending");
};

/** How far down the window the pane starts, which the keyboard's own measure leaves out. */
const useWindowTop = () => {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const [top, setTop] = useState(0);

  const onLayout = useCallback(
    () => ref.current?.measureInWindow((_x, y) => setTop(Math.round(y))),
    []
  );

  return { ref, onLayout, top };
};

export const OutputReview = ({
  hostId,
  sessionId,
}: {
  readonly hostId: string;
  readonly sessionId: string;
}) => {
  const connection = useHost(hostId);
  const session = useSessionContext(connection, sessionId);
  const { live, fold, workspacePath: repo } = session;
  const [started, setStarted] = useState<string | null>(null);
  const { ref, onLayout, top } = useWindowTop();

  const latest =
    fold === null
      ? null
      : reviewedTurn(
          fold.turns.map((t) => t.turn),
          null
        );

  const turn = latest === null || latest.status === "working" ? null : latest;
  const head = summaryCommit(turn);

  // With no checkpoint or folder there is no summary to look up, so no answer to wait for.
  const unaskable = turn !== null && (head === null || (session.workspaceRead && repo === null));

  const read = useSummaryRead(live, repo, turn);

  return (
    <View ref={ref} onLayout={onLayout} style={{ flex: 1 }}>
      <ReviewGate
        folded={fold !== null}
        turnId={turn?.id ?? null}
        read={unaskable ? "none" : read}
        started={started}
        connection={useShownConnection(connection)}
        hostName={connection?.name ?? null}
        onStart={setStarted}
        review={({ turnId, summaryId }) => (
          <ReviewScreen
            key={`${turnId}/${summaryId}`}
            hostId={hostId}
            sessionId={sessionId}
            turnId={turnId}
            summaryId={summaryId}
            windowTop={top}
          />
        )}
      />
    </View>
  );
};
