/**
 * The agent session thread (MX-E, MR-1a to MR-1d): the transcript as a virtualized list on the
 * open ground under floating chrome that hides on scrolling back, every Turn in order, older ones
 * paged in on scrolling up, the inline Critical finding, suggested chips and the composer; no
 * horizon. Data comes from the Host's shared connection.
 */
import type { RiskFinding, SessionId, Turn } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import {
  type RefObject,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  FlatList,
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  Pressable,
  Text,
  View,
} from "react-native";
import { PaneSafeArea } from "../duo/PaneSafeArea.tsx";
import { useNavigation } from "../navigation/navigation.ts";
import { TelemetryNotice } from "../settings/telemetry/TelemetryNotice.tsx";
import { sessionCelestial } from "../celestial";
import { useAttachments } from "../composer/useAttachments.ts";
import { steersAttachmentsFor } from "../composer/modelNames.ts";
import { sheetContextOf } from "../composer/useModelSheet.ts";
import { useVoiceInput } from "../composer/useVoiceInput.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useHost, useLiveHost } from "../runtime/hosts.tsx";
import { useThreadAside } from "../aside/index.ts";
import { useThreadState, useWorkspace } from "./useThread.ts";
import { useUnfoldWatch } from "./useUnfoldWatch.ts";
import { composerMode } from "./composer.ts";
import { Composer, Suggestions } from "./Composer.tsx";
import { openThread, type ThreadController } from "./controller.ts";
import { latestSecretOutcome } from "./fold.ts";
import { hostThreadSource } from "./hostSource.ts";
import { useMenuActions } from "../menus/index.ts";
import { type MobileColours, themedStyles, useReducedMotion } from "../theme/index.ts";
import { RiseHorizon, RiseLayer, useRise } from "./Rise.tsx";
import { jumpToLatest, moreMenu } from "./chrome/more.ts";
import { type SlotNode, StateLine, ThreadHeader } from "./chrome/ThreadHeader.tsx";
import {
  CHROME_AT_LATEST,
  chromeScroll,
  chromeArrangement,
  type PaneSize,
} from "./chrome/visibility.ts";
import { Diamond, Row, type RowSession, type ThreadFocus } from "./Row.tsx";
import {
  clockOf,
  type HeaderLine,
  headerLine,
  outgoingRows,
  threadRows,
  type ThreadRow,
} from "./rows.ts";
import {
  canReview,
  chipAction,
  openCritical,
  type Suggestion,
  suggestions,
} from "./suggestions.ts";
import { threadKey, threads } from "./threads.ts";
import { useAfter } from "../runtime/useAfter.ts";
import * as Shared from "../shared/ThreadParts.tsx";
import { useSharedThread } from "../shared/useSharedThread.ts";
import { ReconnectingLine } from "../states/thread.tsx";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { liveVisualizations, revisedIds } from "../visualization/index.ts";
import { cardRow } from "./TranscriptCards.tsx";
import { type GivenConstellation, useTranscriptCards } from "./useTranscriptCards.ts";

export interface ThreadScreenProps {
  readonly hostId: string;
  readonly sessionId: SessionId;
  readonly onBack: () => void;
  /** Opens the session in Review (M5); its Review route otherwise. */
  readonly onOpenReview?: () => void;
  /** The iPhone Duo (D6): tapping a step or the finding focuses it; `focusedKey` marks it. */
  readonly onFocus?: (focus: ThreadFocus) => void;
  readonly focusedKey?: string | null;
  /** The iPhone Duo (D7): a minimum height that keeps the chips and composer below the fold. */
  readonly composerSlot?: "inline" | { readonly minHeight: number };
  /** Takes the place of the state line: a Lead's constellation, which opens its Tasks (MR-2a). */
  readonly subtitle?: (line: HeaderLine) => ReactNode;
  /** After the newest Turn, in the transcript: a constellation's completion card, given that Turn. */
  readonly atLatest?: ((last: Turn | null) => ReactNode) | undefined;
  /** Over the suggestions and composer: the lead's notice of a claim handed to the user. */
  readonly aboveComposer?: ReactNode;
  /** Just started from New session: the celestial rises off the horizon into the header (MX-AS). */
  readonly rise?: boolean;
  /** The Constellation this transcript belongs to, when the screen holds it: its cards' source. */
  readonly constellation?: GivenConstellation | undefined;
}

interface HeldThread {
  readonly controller: ThreadController | null;
  /** False while the Host reconnects; the controller and its transcript stay. */
  readonly live: boolean;
  /** When the Host was last live, in the phone's time ("11:42"); null while it is. */
  readonly lostAt: string | null;
}

/** When `live` last went false, as the phone's clock read it; null while live. */
const useLostAt = (live: boolean): string | null => {
  const [lostAt, setLostAt] = useState<string | null>(null);

  useEffect(() => {
    setLostAt(live ? null : clockOf(new Date()));
  }, [live]);

  return live ? null : lostAt;
};

/**
 * The Host and session's thread, opened once the Host is first live and kept
 * through reconnects (`threads.ts`); `live` is false while it reconnects.
 */
const useController = (connection: HostConnection | null, sessionId: SessionId): HeldThread => {
  const live = useLiveHost(connection);
  const [controller, setController] = useState<ThreadController | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const opened = connection !== null && (live !== null || controller !== null);

  useEffect(() => {
    const first = liveRef.current;

    if (!opened || connection === null) return;

    const lease = threads.acquire(
      threadKey(connection.hostId, sessionId),
      first === null
        ? null
        : () =>
            openThread(hostThreadSource(connection, first), sessionId, {
              hostName: connection.name,
            })
    );

    if (lease === null) return;
    setController(lease.controller);

    return () => {
      lease.release();
      setController(null);
    };
  }, [opened, connection, sessionId]);

  // A new epoch is a new connection: writes that failed while it was down go again.
  const epoch = live?.epoch ?? null;

  useEffect(() => {
    if (epoch !== null) controller?.reconnected();
  }, [controller, epoch]);

  useEffect(() => {
    controller?.hostLive(live !== null);
  }, [controller, live]);

  const lostAt = useLostAt(live !== null);

  return { controller, live: live !== null, lostAt };
};

const FindingRow = ({
  finding,
  onPress,
}: {
  readonly finding: RiskFinding;
  readonly onPress?: (() => void) | undefined;
}) => {
  const styles = useStyles();

  return (
    <Pressable style={styles.finding} disabled={onPress === undefined} onPress={onPress}>
      <Diamond />
      <Text style={styles.findingTitle} numberOfLines={2}>
        {finding.title}
      </Text>
      <Text style={styles.findingWhere} numberOfLines={1}>
        {finding.path.slice(finding.path.lastIndexOf("/") + 1)}:{finding.lines.start}
      </Text>
    </Pressable>
  );
};

const VIEWABILITY = { itemVisiblePercentThreshold: 50, minimumViewTime: 250 };

const keyOf = (row: ThreadRow) => row.key;

export const ThreadScreen = ({
  hostId,
  sessionId,
  onBack,
  onOpenReview,
  onFocus,
  focusedKey = null,
  composerSlot = "inline",
  subtitle,
  atLatest,
  aboveComposer,
  rise: risen = false,
  constellation,
}: ThreadScreenProps) => {
  const connection = useHost(hostId);
  const unfoldWatch = useUnfoldWatch(connection);
  const rise = useRise(risen);
  const navigation = useNavigation();
  const styles = useStyles();
  const onMenuAction = useMenuActions();
  const { controller, live, lostAt } = useController(connection, sessionId);
  const state = useThreadState(controller);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const visible = useRef<ReadonlyArray<string>>([]);
  const fold = state?.fold ?? null;
  const workspaceId = fold?.session.workspaceId ?? null;
  const workspace = useWorkspace(controller, workspaceId);
  const shared = useSharedThread(connection, sessionId, fold);
  const [sharingOpen, setSharingOpen] = useState(false);
  const listRef = useRef<FlatList<ThreadRow>>(null);
  const baseRef = useRef<SlotNode>(null);
  const chrome = useChrome(listRef);
  const onRiseSlot = rise.onSlot;

  // The slot is measured against the transcript's frame, at the top of the screen.
  const landRise = useCallback(
    (node: SlotNode) => {
      const to = baseRef.current;

      if (to !== null)
        node.measureLayout(to, (x: number, y: number, width: number, height: number) =>
          onRiseSlot({ x, y, width, height })
        );
    },
    [onRiseSlot]
  );

  const stageTarget = useMemo(
    () =>
      connection === null || workspaceId === null ? null : { connection, workspaceId, sessionId },
    [connection, workspaceId, sessionId]
  );

  const attachments = useAttachments(stageTarget);

  const voice = useVoiceInput({
    connection,
    text: state?.text ?? "",
    onText: (text) => controller?.type(text),
  });

  const steers = state?.steers;
  const queued = state?.queued;
  const sends = state?.sends;

  const rows = useMemo(
    // The list is inverted: the newest row first, at the bottom of the screen.
    () =>
      [
        ...threadRows(fold?.turns ?? [], expanded, unfoldWatch),
        ...outgoingRows(steers ?? [], queued, sends),
      ].reverse(),
    [fold?.turns, expanded, unfoldWatch, steers, queued, sends]
  );

  const cardTurns = useMemo(
    () => (fold?.turns ?? []).map(({ turn }) => ({ id: turn.id, startedAt: turn.startedAt })),
    [fold?.turns]
  );

  // Oldest first, as the steers landed: the cards pair them with steered digests in order.
  const steered = useMemo(
    () =>
      rows
        .flatMap((r) =>
          r.kind === "steered" ? [{ key: r.key, turnId: r.turnId, text: r.text }] : []
        )
        .reverse(),
    [rows]
  );

  const cards = useTranscriptCards(
    hostId,
    sessionId,
    cardTurns,
    steered,
    constellation,
    fold?.session.worker ?? null
  );

  const revised = useMemo(() => revisedIds(fold?.turns ?? []), [fold?.turns]);
  const [onScreen, setOnScreen] = useState<ReadonlyArray<number>>([]);
  const liveFrames = useMemo(() => liveVisualizations(rows, onScreen), [rows, onScreen]);

  const restoreRef = useRef(attachments.restore);
  restoreRef.current = attachments.restore;

  // A failed steer's files come back as chips with its text.
  const editSteer = useCallback(
    (id: string) => restoreRef.current(controller?.editSteer(id) ?? []),
    [controller]
  );

  const sendAgain = useCallback((id: string) => controller?.sendAgain(id), [controller]);

  const rowsRef = useRef<ReadonlyArray<ThreadRow>>(rows);
  rowsRef.current = rows;

  const findings = state?.findings ?? [];
  const critical = openCritical(findings);

  const criticals = useMemo(
    () => findings.filter((f) => f.severity === "critical" && f.status === "open"),
    [findings]
  );

  const criticalPaths = useMemo(() => new Set(criticals.map((f) => f.path)), [criticals]);

  const harness = fold?.session.harness ?? null;
  const planet = fold?.session.celestial ?? null;

  const rowSession = useMemo(
    (): RowSession | undefined =>
      harness === null ? undefined : { hostId, sessionId, body: sessionCelestial(planet), harness },
    [hostId, sessionId, planet, harness]
  );

  const toggle = useCallback(
    (key: string) =>
      setExpanded((open) => {
        const next = new Set(open);

        if (!next.delete(key)) next.add(key);

        return next;
      }),
    []
  );

  const report = useCallback(() => {
    if (AppState.currentState === "active") controller?.seen(visible.current);
  }, [controller]);

  const reportRef = useRef(report);
  reportRef.current = report;

  const onViewable = useRef(
    ({
      viewableItems,
    }: {
      readonly viewableItems: ReadonlyArray<{ readonly index?: number | null | undefined }>;
    }) => {
      setOnScreen(viewableItems.flatMap(({ index }) => (index == null ? [] : [index])));
      visible.current = viewableItems.flatMap((token) => {
        const row: ThreadRow | undefined =
          token.index === null || token.index === undefined
            ? undefined
            : rowsRef.current[token.index];

        return row === undefined ? [] : [row.turnId];
      });
      reportRef.current();
    }
  );

  // Brief reconnects (the app coming back, a network change) stay quiet.
  const away = useAfter(!live);
  const asOf = away ? lostAt : null;
  const slowToOpen = useAfter(state === null || fold === null);

  const aside = useThreadAside(controller, fold, {
    host: connection?.name ?? "",
    away,
    harness: fold?.session.harness ?? "claude",
  });

  // A new Turn ending on screen, or coming back to the app, moves the read position.
  useEffect(report, [report, fold?.turns]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", () => reportRef.current());

    return () => listener.remove();
  }, []);

  if (connection === null)
    return <Missing onBack={onBack} text="This host isn't linked to this iPhone" />;

  if (state === null || fold === null)
    return <Missing onBack={onBack} text={state?.failure ?? (slowToOpen ? "Connecting…" : "")} />;

  const { session } = fold;
  const last = fold.turns.at(-1)?.turn ?? null;

  const mode = composerMode({
    state: session.state,
    lastTurn: last?.status ?? null,
    pendingApprovals: fold.pendingApprovals,
    canSteer: controller?.canSteer ?? false,
  });

  const chips = suggestions({
    state: session.state,
    lastTurn: last?.status ?? null,
    findings,
  });

  const openReview = () =>
    onOpenReview === undefined
      ? navigation.push({ screen: "review", hostId, sessionId, turnId: null })
      : onOpenReview();

  const more = moreMenu(
    shared.viewer.kind === "owner",
    canReview(fold.turns.map(({ turn }) => turn.status)),
    openReview,
    () => setSharingOpen(true)
  );

  const pick = (chip: Suggestion) => {
    const action = chipAction(chip, hostId, sessionId);

    if (action.kind === "fill") controller?.type(action.text);
    else openReview();
  };

  return (
    <PaneSafeArea style={styles.screen}>
      {/* Its frame is the pane's: the keyboard pads inside it, so the arrangement holds (MR-1c). */}
      <KeyboardAvoidingView style={styles.screen} behavior="padding" onLayout={chrome.onLayout}>
        {/* At the top of the screen, so the rise reads the same frame against it as before. */}
        <View
          ref={baseRef}
          style={styles.list}
          onLayout={(event) => {
            rise.onTranscript(event.nativeEvent.layout);
          }}
        >
          <RiseHorizon rise={rise} />
          <FlatList
            ref={listRef}
            style={styles.list}
            contentContainerStyle={[styles.listContent, { paddingBottom: chrome.height + 12 }]}
            data={rows}
            inverted
            keyExtractor={keyOf}
            renderItem={({ item }) =>
              cardRow(cards, item) ?? (
                <Row
                  row={item}
                  criticalPaths={criticalPaths}
                  onToggle={toggle}
                  onFocus={onFocus}
                  focused={item.key === focusedKey}
                  onEditSteer={editSteer}
                  onSendAgain={sendAgain}
                  hostId={hostId}
                  hostName={connection.name}
                  session={rowSession}
                  onMenuAction={onMenuAction}
                  revised={revised}
                  liveFrames={liveFrames}
                  sharing={shared.rows}
                  away={away}
                />
              )
            }
            ListHeaderComponent={
              <Latest
                empty={session.turnCount === 0 && rows.length === 0}
                atLatest={atLatest?.(last)}
                critical={critical}
                lastTurnId={last?.id ?? null}
                onFocus={onFocus}
              />
            }
            // Inverted: the end is the top, the oldest Turn; older ones page in from there.
            onEndReached={() => controller?.loadOlder()}
            onEndReachedThreshold={1.5}
            ListFooterComponent={<OlderNote loading={state.older === "loading"} />}
            initialNumToRender={16}
            maxToRenderPerBatch={12}
            windowSize={9}
            removeClippedSubviews
            onViewableItemsChanged={onViewable.current}
            viewabilityConfig={VIEWABILITY}
            keyboardDismissMode="interactive"
            onScroll={({ nativeEvent }) =>
              chrome.onScroll(
                nativeEvent.contentOffset.y,
                nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height
              )
            }
            scrollEventThrottle={32}
          />
          <ThreadHeader
            arrangement={chrome.arrangement}
            shown={chrome.shown}
            title={session.title === "" ? "Untitled" : session.title}
            subtitle={(subtitle ?? stateLine)(headerLine(session, workspace?.name ?? null, asOf))}
            celestial={{
              body: sessionCelestial(session.celestial),
              harness: session.harness,
              working: !away && (session.state === "working" || session.state === "starting"),
            }}
            criticals={criticals.length}
            onBack={onBack}
            onCompose={() => navigation.openNewSession(workspaceId ?? undefined)}
            more={more}
            sharing={
              // Share lives in More; who is watching, or a Teammate's role, still shows here.
              shared.shown || shared.viewer.kind === "teammate" ? (
                <Shared.HeaderSharing shared={shared} onShare={() => setSharingOpen(true)} />
              ) : undefined
            }
            aside={aside.pill}
            away={away}
            rising={rise.rising}
            onSlot={landRise}
            onHeight={chrome.setHeight}
          />
          {chrome.shown ? null : <JumpToLatest onPress={chrome.toLatest} />}
        </View>
        <View
          style={[
            styles.bottom,
            composerSlot === "inline"
              ? null
              : { minHeight: composerSlot.minHeight, justifyContent: "flex-end" },
          ]}
        >
          {away ? <ReconnectingLine host={connection.name} onRetry={connection.retryNow} /> : null}
          {aboveComposer}
          <TelemetryNotice
            connection={connection}
            onWhatsSent={() => navigation.push({ screen: "telemetry" })}
          />
          <Suggestions items={chips} onPick={pick} />
          <Shared.SendCommentsBar count={shared.sendable.length} onSend={shared.send} />
          <Shared.QueuedTurns shared={shared} />
          {Shared.commenting(shared) ? (
            <Shared.SharedCommentComposer shared={shared} />
          ) : (
            <Composer
              mode={mode}
              text={state.text}
              harness={session.harness}
              model={session.model}
              celestial={session.celestial}
              requests={{
                requests: fold.pendingApprovals,
                answering: state.answering,
                errors: state.requestErrors,
                enabled: live,
                onRespond: (request, decision) => void controller?.respond(request, decision),
                onProvideSecret: (request, typed) => void controller?.provideSecret(request, typed),
                settled: latestSecretOutcome(fold),
                host: { hostId: connection.hostId, name: connection.name },
              }}
              subagents={fold.subagents}
              contextUsage={session.contextUsage}
              sheet={sheetContextOf(connection, live, fold)}
              workingSince={last?.status === "working" ? last.startedAt : null}
              asOf={asOf}
              draftStatus={state.draftStatus}
              error={state.error}
              onChange={(text) => controller?.type(text)}
              attach={attachments.input}
              attaching={attachments.staging}
              voice={voice}
              onSend={() => {
                voice?.release();
                const sent = attachments.submission();
                const steers = steersAttachmentsFor(hostId, session.harness);
                void controller?.submit(sent.attachments, steers).then((taken) => {
                  if (taken) sent.done();
                });
              }}
              onQueue={() => {
                voice?.release();
                const held = attachments.submission();

                if (controller?.queue(held.attachments) === true) held.done();
              }}
              onStop={() => void controller?.interrupt()}
              oneLine={chrome.arrangement === "pill"}
            />
          )}
        </View>
        <Shared.SharedSheets
          shared={shared}
          connection={connection}
          sessionId={sessionId}
          title={session.title}
          harness={session.harness}
          sharing={sharingOpen}
          onCloseShare={() => setSharingOpen(false)}
        />
        {aside.sheet}
        <RiseLayer
          rise={rise}
          body={sessionCelestial(session.celestial)}
          harness={session.harness}
        />
      </KeyboardAvoidingView>
    </PaneSafeArea>
  );
};

/** The newest end of the transcript: "No turns yet", a constellation's card, the open finding. */
const Latest = ({
  empty,
  atLatest,
  critical,
  lastTurnId,
  onFocus,
}: {
  readonly empty: boolean;
  readonly atLatest: ReactNode;
  readonly critical: RiskFinding | null;
  readonly lastTurnId: string | null;
  readonly onFocus: ((focus: ThreadFocus) => void) | undefined;
}) => {
  const styles = useStyles();

  return (
    <>
      {empty ? (
        <Text style={styles.noTurns} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          No turns yet
        </Text>
      ) : null}
      {atLatest}
      {critical === null ? null : (
        <FindingRow
          finding={critical}
          onPress={
            onFocus === undefined || lastTurnId === null
              ? undefined
              : () =>
                  onFocus({
                    key: `finding:${critical.id}`,
                    turnId: lastTurnId,
                    kind: "finding",
                    label: critical.title,
                    paths: [critical.path],
                  })
          }
        />
      )}
    </>
  );
};

/** At the top of the thread while older Turns are on their way. */
const OlderNote = ({ loading }: { readonly loading: boolean }) => {
  const styles = useStyles();

  return loading ? <Text style={styles.older}>Loading earlier turns…</Text> : null;
};

const Missing = ({ text, onBack }: { readonly text: string; readonly onBack: () => void }) => {
  const styles = useStyles();
  const [height, setHeight] = useState(0);

  return (
    <PaneSafeArea style={styles.screen}>
      <View style={styles.screen}>
        <Text style={[styles.missing, { paddingTop: height + 16 }]}>{text}</Text>
        <ThreadHeader
          arrangement="buttons"
          shown
          title=""
          subtitle={null}
          celestial={null}
          criticals={0}
          onBack={onBack}
          more={null}
          onHeight={setHeight}
        />
      </View>
    </PaneSafeArea>
  );
};

const stateLine = (line: HeaderLine) => <StateLine line={line} />;

/** MR-1b: back to the newest Turn while the chrome is away. */
const JumpToLatest = ({ onPress }: { readonly onPress: () => void }) => {
  const styles = useStyles();

  return (
    <Pressable
      style={styles.jump}
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel="Jump to latest"
    >
      <Text style={styles.jumpGlyph} allowFontScaling={false}>
        ↓
      </Text>
    </Pressable>
  );
};

/** The floating chrome's state: shown or away as the list scrolls, its arrangement and its height. */
const useChrome = (listRef: RefObject<FlatList<ThreadRow> | null>) => {
  const [shown, setShown] = useState(true);
  const [height, setHeight] = useState(0);
  const [pane, setPane] = useState<PaneSize | null>(null);
  const reduced = useReducedMotion();
  const scroll = useRef(CHROME_AT_LATEST);

  const onScroll = useCallback((offset: number, end: number) => {
    scroll.current = chromeScroll(scroll.current, offset, end);
    setShown(scroll.current.shown);
  }, []);

  const onLayout = useCallback(({ nativeEvent }: LayoutChangeEvent) => {
    const { width, height: tall } = nativeEvent.layout;

    setPane((was) => (was?.width === width && was.height === tall ? was : { width, height: tall }));
  }, []);

  const toLatest = useCallback(
    () => listRef.current?.scrollToOffset(jumpToLatest(reduced)),
    [listRef, reduced]
  );

  return {
    shown,
    height,
    setHeight,
    arrangement: chromeArrangement(pane),
    onScroll,
    onLayout,
    toLatest,
  };
};

// The arrow defers `makeStyles`, defined just below.
const useStyles = themedStyles((colours) => makeStyles(colours));

const makeStyles = (colours: MobileColours) =>
  ({
    screen: { flex: 1, backgroundColor: colours.ground },
    list: { flex: 1 },
    listContent: { paddingHorizontal: 12, paddingTop: 16, paddingBottom: 12 },
    finding: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      minHeight: 40,
      paddingLeft: 12,
      marginHorizontal: 6,
      borderLeftWidth: 2,
      borderLeftColor: colours.severityCritical,
      marginBottom: 8,
    },
    findingTitle: {
      ...mobileType.callout,
      fontWeight: "500",
      color: colours.textStrong,
      flex: 1,
    },
    findingWhere: { ...mobileType.index, color: colours.textSubtle },
    // MX-E: the composer's foot sits on the home-indicator inset, with nothing added.
    bottom: { gap: 10, paddingHorizontal: 10, paddingTop: 4 },
    noTurns: { ...mobileType.callout, color: colours.textSubtle, textAlign: "center", padding: 12 },
    older: { ...mobileType.footnote, color: colours.textSubtle, textAlign: "center", padding: 12 },
    missing: { ...mobileType.callout, color: colours.textSubtle, padding: 16 },
    jump: {
      position: "absolute",
      bottom: 12,
      alignSelf: "center",
      width: 44,
      height: 44,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: colours.hairline,
      backgroundColor: colours.panel,
      alignItems: "center",
      justifyContent: "center",
    },
    jumpGlyph: { fontSize: 20, lineHeight: 24, color: colours.textStrong },
  }) as const;
