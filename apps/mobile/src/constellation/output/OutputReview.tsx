/**
 * The Output's Review tab over a Host (ENG-1680): the latest ended Turn's review in the pane,
 * following the Risk Summary the Host already has. It starts one only when the user asks.
 */
import { type ComponentRef, useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { summaryCommit } from "../../duo/turnSummary.ts";
import { useSessionContext } from "../../duo/useSessionContext.ts";
import { useShownConnection } from "../../duo/useShownConnection.ts";
import { ReviewScreen } from "../../review/ReviewScreen.tsx";
import { reviewedTurn } from "../../review/useReview.ts";
import { useHost } from "../../runtime/hosts.tsx";
import { ReviewGate } from "./ReviewGate.tsx";
import { useSummaryRead } from "./useSummaryRead.ts";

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
