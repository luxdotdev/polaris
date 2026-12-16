/**
 * What the queue sends: Accept through `useAcceptReview` (MX-T's confirmation while Criticals are
 * open, keeping their ◆ count), and "Ask {harness} to fix" on the hero's top finding or from MX-T.
 */
import { GitDiffSpec, harnessEntry, type RiskFinding, SessionId, TurnId } from "@polaris/protocol";
import { mobileType, mobileWeight } from "@polaris/ui/tokens";
import { Effect, Match } from "effect";
import { Pressable, Text, View } from "react-native";
import { awayLabel } from "../../home/model/away.ts";
import { haptics } from "../../motion/index.ts";
import type { LiveHost } from "../../runtime/hostConnection.ts";
import { useHost, useLiveHost } from "../../runtime/hosts.tsx";
import { themedStyles } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { AcceptChip, CriticalConfirmation, canAccept, useAcceptReview } from "../accept/index.ts";
import { acceptCommand, askToFixCommand, flaggedCode } from "../actions.ts";
import { type DiffFileInput, fileLines } from "../diffRows.ts";
import { parsePatch } from "../patch.ts";
import { firstFailure, reviewSlot } from "../submissions.ts";
import { useReviewSubmissions } from "../useSubmissions.ts";
import {
  openCriticals,
  type QueueItem,
  queueAcceptLabel,
  queueAcceptNotice,
  queueAcceptState,
} from "./queue.ts";

const harnessName = (item: QueueItem): string =>
  harnessEntry(item.row.session.harness)?.name ?? item.row.session.harness;

const useQueueSubmit = (item: QueueItem) => {
  const live = useLiveHost(useHost(item.row.hostId));
  const away = awayLabel(item.row.connection, item.row.hostName);

  return { live, submissions: useReviewSubmissions(item.row.hostId, live, away) };
};

/** Accept from the queue: "Accept", or "◆ 1 Accept" while a Critical is open. */
export const QueueAccept = ({ item }: { readonly item: QueueItem }) => {
  const styles = useStyles();
  const { submissions } = useQueueSubmit(item);
  const sessionId = item.row.session.id;
  const turnId = item.turn?.turnId ?? null;
  const slot = turnId === null ? null : reviewSlot.accept(sessionId, turnId);

  const state = queueAcceptState(
    item,
    slot === null ? null : (submissions.state(slot)?.kind ?? null)
  );

  const sending = state.kind === "sending";
  const label = queueAcceptLabel(state);
  const critical = openCriticals(item);

  const { submit } = submissions;

  const onAccept = () => {
    if (slot === null || turnId === null) return;
    void submit(slot, "", () => acceptCommand(sessionId, turnId)).then((failure) => {
      if (failure === null) haptics.approve();
    });
  };

  const review = useAcceptReview({
    scope: item.row.key,
    state,
    findings: item.turn?.risk.kind === "summary" ? item.turn.risk.summary.findings : [],
    onAccept,
  });

  const asks = useAskToFix(item);
  const enabled = canAccept(state);

  // Each failure stays with its slot until that action goes again, whichever well shows it.
  const shown = queueAcceptNotice(
    state,
    submissions.state,
    slot,
    item.findings.flatMap((f) =>
      f.severity === "critical" && f.status === "open" ? [reviewSlot.fix(sessionId, f.id)] : []
    )
  );

  return (
    <View style={styles.acceptWrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={critical > 0 ? `${label}, ${critical} critical open` : label}
        accessibilityState={{ disabled: !enabled, busy: sending }}
        disabled={!enabled}
        onPress={review.accept}
        style={({ pressed }) => [styles.accept, pressed ? styles.pressed : null]}
      >
        <AcceptChip count={critical} />
        <Text
          maxFontSizeMultiplier={CHROME_TEXT_SCALE}
          style={[styles.label, !enabled && styles.off]}
        >
          {label}
        </Text>
      </Pressable>
      {shown === null ? null : (
        <Text maxFontSizeMultiplier={CHROME_TEXT_SCALE} style={styles.notice} numberOfLines={2}>
          {shown}
        </Text>
      )}
      <CriticalConfirmation
        confirming={review.confirming}
        confirm={review.confirm}
        dismiss={review.dismiss}
        turnNumber={item.turn?.number ?? item.row.session.turnCount}
        agentName={harnessName(item)}
        onAsk={(criticals) => {
          criticals.forEach(asks.ask);
        }}
      />
    </View>
  );
};

const decoder = new TextDecoder();

/** The turn's lines in the finding's file, for the quote "Ask to fix" sends. */
const findingLines = (live: LiveHost, cwd: string, item: QueueItem, finding: RiskFinding) =>
  Effect.gen(function* () {
    const turnId = item.turn?.turnId ?? "";

    const diff = yield* live.client["git.diff"]({
      cwd,
      spec: GitDiffSpec.cases.Turn.make({
        sessionId: SessionId.make(item.row.session.id),
        turnId: TurnId.make(turnId),
      }),
    });

    const bytes = yield* live.blobs.take(diff.blobId);

    const files = parsePatch(decoder.decode(bytes)).map((diff): DiffFileInput => ({
      diff,
      added: 0,
      removed: 0,
    }));

    return fileLines(files, finding.path);
  }).pipe(Effect.orElseSucceed(() => []));

/** Sends "Ask {harness} to fix" for a finding: a feedback Turn quoting its lines. */
const useAskToFix = (item: QueueItem) => {
  const { live, submissions } = useQueueSubmit(item);
  const { session } = item.row;

  const ask = (finding: RiskFinding) => {
    const slot = reviewSlot.fix(session.id, finding.id);

    // Offline the slot still records why, with no lines to quote.
    const lines =
      live === null
        ? Promise.resolve([])
        : Effect.runPromise(findingLines(live, session.cwd, item, finding));

    void lines
      .then((read) => {
        const code = flaggedCode(finding, read);

        return submissions.submit(slot, code, (commentId) =>
          askToFixCommand(session.id, finding, code, commentId)
        );
      })
      .then((failure) => {
        if (failure === null) haptics.send();
      });
  };

  const slotOf = (finding: RiskFinding) =>
    submissions.state(reviewSlot.fix(session.id, finding.id));

  const state = (finding: RiskFinding) => slotOf(finding)?.kind ?? null;

  const failure = (finding: RiskFinding) =>
    firstFailure(submissions.state, [reviewSlot.fix(session.id, finding.id)]);

  return { ask, state, failure };
};

/** "Ask Claude Code to fix" on the hero's top finding. */
export const AskToFix = ({
  item,
  finding,
}: {
  readonly item: QueueItem;
  readonly finding: RiskFinding;
}) => {
  const styles = useStyles();
  const { ask, state: stateOf, failure } = useAskToFix(item);
  const state = stateOf(finding);
  const notice = failure(finding);
  const harness = harnessName(item);

  const label = Match.value(state).pipe(
    Match.when("sent", () => `Sent to ${harness}`),
    Match.when("sending", () => "Sending…"),
    Match.orElse(() => `Ask ${harness} to fix`)
  );

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        disabled={state === "sending" || state === "sent"}
        onPress={() => ask(finding)}
        style={({ pressed }) => [styles.ghost, pressed ? styles.pressed : null]}
      >
        <Text maxFontSizeMultiplier={CHROME_TEXT_SCALE} style={styles.ghostLabel} numberOfLines={1}>
          {label}
        </Text>
      </Pressable>
      {notice === null ? null : (
        <Text maxFontSizeMultiplier={CHROME_TEXT_SCALE} style={styles.notice} numberOfLines={2}>
          {notice}
        </Text>
      )}
    </View>
  );
};

const useStyles = themedStyles((c) => ({
  acceptWrap: { alignItems: "flex-end", gap: 4 },
  accept: {
    height: 34,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: c.edge,
  },
  off: { color: c.textSubtle },
  pressed: { transform: [{ scale: 0.97 }] },
  label: { ...mobileType.subhead, fontWeight: mobileWeight.medium, color: c.textStrong },
  notice: { ...mobileType.footnote, color: c.failedText, maxWidth: 220 },
  ghost: { height: 34, justifyContent: "center", paddingHorizontal: 15, borderRadius: 999 },
  ghostLabel: { ...mobileType.footnote, fontWeight: mobileWeight.medium, color: c.textSubtle },
}));
