/**
 * The constellation view on iPhone (Paper MR-2a to MR-2c; ENG-1660): the Lead's thread, its
 * constellation folded into the title's subtitle ("Working · Mobile redesign 5/12 ●"). Tapping it
 * opens the Tasks sheet at medium; a star or a Task opens its Task sheet (MX-Z); the summary, the
 * stats sheet.
 */
import { SessionId } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { useEffect, useMemo, useState } from "react";
import { Keyboard, Pressable, Text, View } from "react-native";
import { useDuoThread, useLeadThread } from "../../duo/duoThread.ts";
import { claimChoices, useKept } from "../../duo/kept.ts";
import { PaneSafeArea } from "../../duo/PaneSafeArea.tsx";
import { useNavigation } from "../../navigation/navigation.ts";
import { shortHostName } from "../../home/model/format.ts";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import { useHost } from "../../runtime/hosts.tsx";
import { themedStyles } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { ThreadScreen } from "../../thread/index.ts";
import type { HeaderLine } from "../../thread/rows.ts";
import { elapsed } from "../copy.ts";
import { ConstellationShown } from "../feed.ts";
import { type ConstellationSource, constellationView } from "../model.ts";
import {
  CompletionCardContent,
  reportedPrice,
  statsShown,
  useConstellationStats,
} from "../stats/index.ts";
import { type DigestLedger, useConstellationShown } from "../useConstellation.ts";
import { useVerdicts } from "../useVerdicts.ts";
import { ClaimNotice } from "./ClaimNotice.tsx";
import { taskDetail } from "./detail.ts";
import { type OpenSheet, renderClaimSheet, renderStatsSheet } from "./sheets.tsx";
import { starChartOf } from "./stars.ts";
import { TaskSheet } from "./TaskSheet.tsx";
import { type LeadProgress, leadLine, leadProgress, tasksSummary } from "./subtitle.ts";
import { TasksSheet } from "./TasksSheet.tsx";
import { chipReading, claimNotice, completes, reviewTurnOf } from "./wiring.ts";

/** Re-render elapsed times while the screen is open; nothing runs on the Host for it. */
const useNow = (everyMs: number) => {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);

    return () => clearInterval(timer);
  }, [everyMs]);

  return now;
};

/** `value` as of the last tick of `now`: a busy constellation re-reads its stats once a tick. */
const useThrottled = <T,>(value: T, now: number): T => {
  const [held, setHeld] = useState(value);

  useEffect(() => {
    setHeld(value);
  }, [now]);

  return held;
};

/** The stats chip's reading: how long the constellation has run, stopping once it completes. */
const runTime = (source: ConstellationSource, now: number): string => {
  const c = source.constellation;
  const until = c.state === "completed" || c.state === "archived" ? Date.parse(c.updatedAt) : now;

  return elapsed(Date.parse(c.createdAt), until);
};

/** "Working · Mobile redesign 5/12 ● ›": the Lead's state, then its constellation (MR-2a). */
const ConstellationLine = ({
  line,
  progress,
  onPress,
}: {
  readonly line: HeaderLine;
  readonly progress: LeadProgress;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();
  const copy = leadLine(line, progress);

  return (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={copy.label}
      style={({ pressed }) => [styles.line, pressed ? styles.pressed : null]}
    >
      {copy.asOf === null ? (
        <>
          <Text style={styles.lineFixed} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
            <Text style={styles.lineState}>{copy.state}</Text>
            {" ·"}
          </Text>
          <Text style={styles.lineName} numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
            {progress.name}
          </Text>
          <Text style={styles.lineFixed} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
            {progress.progress}
          </Text>
        </>
      ) : (
        // Stale: "as of" takes the place of the name and counts; the label still says them.
        <Text style={styles.lineFixed} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
          <Text style={styles.lineState}>{copy.state}</Text>
          {` · ${copy.asOf}`}
        </Text>
      )}
      {progress.needsYou === 0 ? null : <View style={styles.needsYou} />}
      <Text style={styles.lineText} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
        ›
      </Text>
    </Pressable>
  );
};

const LEAD = { role: "lead" } as const;

export interface ChartedThreadProps {
  readonly connection: HostConnection;
  readonly constellationId: string;
  readonly source: ConstellationSource;
  /** The Lead's digests, for the transcript's update cards; a gallery may have none. */
  readonly ledger?: DigestLedger;
  readonly onBack: (() => void) | undefined;
  /** The graph is from a connection since lost ("11:42"), the new one's Snapshot not yet in. */
  readonly staleSince?: string | null;
  readonly stale?: string | null;
}

/** The Lead's thread with its constellation in the subtitle, and the sheets that opens. */
export const ChartedThread = ({
  connection,
  constellationId,
  source,
  ledger,
  onBack,
  staleSince = null,
  stale = null,
}: ChartedThreadProps) => {
  const styles = useStyles();
  const verdicts = useVerdicts(connection, constellationId, source);
  const navigation = useNavigation();
  const now = useNow(30_000);
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [lastClaim, setLastClaim] = useState<string | null>(null);
  const [choices, setChoice] = useKept(claimChoices);
  const view = useMemo(() => constellationView(source, now, opened), [source, now, opened]);

  const transcript = useMemo(
    () => (ledger === undefined ? undefined : { source, ledger, as: LEAD }),
    [source, ledger]
  );

  const chart = useMemo(() => starChartOf(source), [source]);
  const notice = useMemo(() => claimNotice(source, chart, now), [source, chart, now]);
  const c = source.constellation;
  const statsRevision = useThrottled(c.revision, now);
  const stats = useConstellationStats(connection, constellationId, statsRevision);
  const read = statsShown(stats);
  const progress = useMemo(() => leadProgress(source, now), [source, now]);
  const chip = chipReading(runTime(source, now), read, reportedPrice);
  const duo = useDuoThread();

  useLeadThread(connection.hostId, constellationId, view.leadSessionId);

  const close = () => setSheet(null);

  // The chart's budget is the window's medium detent: a keyboard left up would take that room.
  const openTasks = () => {
    Keyboard.dismiss();
    setSheet({ kind: "tasks" });
  };

  const openTask = (taskId: string) => setSheet({ kind: "task", taskId });

  const openClaim = (taskId: string) => {
    setLastClaim(taskId);
    setSheet({ kind: "claim", taskId });
  };

  const selected = sheet?.kind === "task" ? sheet.taskId : null;
  const star = chart.tasks.find((t) => t.id === selected) ?? null;

  const hostName = (hostId: string) =>
    hostId === connection.hostId ? shortHostName(connection.name) : hostId;

  const detail = star === null ? null : taskDetail(source, star, hostName, now);

  // The lead's last Turn opens in Review, as its thread's Review pill would.
  const reviewButton = (turn: ReturnType<typeof reviewTurnOf>) =>
    turn === null
      ? {}
      : {
          reviewTurn: {
            label: turn.label,
            onPress: () =>
              navigation.push({
                screen: "review",
                hostId: connection.hostId,
                sessionId: view.leadSessionId,
                turnId: turn.turnId,
              }),
          },
        };

  const slot = {
    sheet,
    onClose: close,
    source,
    connection,
    verdicts,
    now,
    chart,
    stats,
    lastClaim,
    choices,
    setChoice,
  };

  return (
    <>
      <ThreadScreen
        hostId={connection.hostId}
        sessionId={SessionId.make(view.leadSessionId)}
        onBack={onBack ?? (() => undefined)}
        {...duo}
        constellation={transcript}
        subtitle={(line) => (
          <ConstellationLine
            line={line.asOf === null && staleSince !== null ? { ...line, asOf: staleSince } : line}
            progress={progress}
            onPress={openTasks}
          />
        )}
        aboveComposer={
          notice === null ? undefined : <ClaimNotice notice={notice} onOpen={openClaim} />
        }
        atLatest={
          completes(c.state)
            ? (last) => (
                <View style={styles.latest}>
                  <CompletionCardContent
                    source={source}
                    stats={read}
                    {...reviewButton(reviewTurnOf(last))}
                    onViewAllTasks={openTasks}
                  />
                </View>
              )
            : undefined
        }
      />
      <TasksSheet
        open={sheet?.kind === "tasks"}
        onClose={close}
        view={view}
        chart={chart}
        summary={tasksSummary(progress, chip)}
        stale={stale}
        selectedTaskId={selected}
        onOpenStats={() => setSheet({ kind: "stats" })}
        verdicts={verdicts}
        hostId={connection.hostId}
        constellationId={constellationId}
        onToggleGroup={(group, next) => setOpened((m) => new Map(m).set(group, next))}
        onPressTask={openTask}
      />
      <TaskSheet
        detail={detail}
        onClose={close}
        onOpenWorker={(session) => {
          close();
          navigation.push({
            screen: "thread",
            hostId: session.hostId,
            sessionId: SessionId.make(session.sessionId),
          });
        }}
        onReviewClaim={openClaim}
      />
      {renderClaimSheet(slot)}
      {renderStatsSheet(slot)}
    </>
  );
};

const Live = ({
  connection,
  constellationId,
  onBack,
}: {
  readonly connection: HostConnection;
  readonly constellationId: string;
  readonly onBack: (() => void) | undefined;
}) => {
  const shown = useConstellationShown(connection, constellationId);

  return ConstellationShown.$match(shown, {
    Loading: () => <Waiting text="Loading the constellation…" />,
    Waiting: ({ line }) => <Waiting text={line} />,
    Refused: ({ message }) => <Waiting text={message} />,
    // Keyed, so one constellation's open sheet and groups never carry over to another.
    Live: ({ followed, stale }) => (
      <ChartedThread
        key={`${connection.hostId}/${constellationId}`}
        connection={connection}
        constellationId={constellationId}
        source={followed.source}
        ledger={followed.ledger}
        staleSince={followed.asOf}
        stale={stale}
        onBack={onBack}
      />
    ),
  });
};

const Waiting = ({ text }: { readonly text: string }) => {
  const styles = useStyles();

  return (
    <PaneSafeArea style={styles.screen}>
      <Text style={styles.meta}>{text}</Text>
    </PaneSafeArea>
  );
};

export interface ConstellationScreenProps {
  readonly hostId: string;
  readonly constellationId: string;
  readonly onBack?: () => void;
}

export const ConstellationScreen = ({
  hostId,
  constellationId,
  onBack,
}: ConstellationScreenProps) => {
  const connection = useHost(hostId);

  return connection === null ? (
    <Waiting text="This host isn't linked to this iPhone." />
  ) : (
    <Live connection={connection} constellationId={constellationId} onBack={onBack} />
  );
};

const useStyles = themedStyles((colours) => ({
  screen: { flex: 1, backgroundColor: colours.ground },
  meta: { ...mobileType.footnote, padding: 20, color: colours.textSubtle },
  latest: { paddingHorizontal: 4, paddingVertical: 8 },
  line: { flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1, maxWidth: "100%" },
  lineText: { ...mobileType.index, color: colours.textSubtle, flexShrink: 1 },
  lineState: { fontWeight: "500", color: colours.textDefault },
  lineFixed: { ...mobileType.index, color: colours.textSubtle, flexShrink: 0 },
  lineName: { ...mobileType.index, color: colours.textDefault, flexShrink: 1 },
  needsYou: { width: 7, height: 7, borderRadius: 4, backgroundColor: colours.needsYouText },
  pressed: { transform: [{ scale: 0.97 }] },
}));
