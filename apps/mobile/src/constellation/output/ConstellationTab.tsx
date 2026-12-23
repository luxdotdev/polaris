/**
 * The Output's Constellation tab (MR-3a–3c), a port of the Desktop App's: the header with
 * "led by", the progress strip, "5/12 accepted" and the next thing that needs you, then the rows.
 * A worker's Output opens on its own Task; its "led by {lead}" goes back to the Lead.
 */
import { mobileType } from "@polaris/ui/tokens";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, View } from "react-native";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import { taskKey } from "../../duo/kept.ts";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { ConstellationShown } from "../feed.ts";
import type { Unsent } from "../unsent.ts";
import { segmentColour } from "../glyphs.tsx";
import type { ConstellationSource } from "../model.ts";
import { useConstellationShown } from "../useConstellation.ts";
import {
  askOf,
  claimIdentityOf,
  claimOf,
  type OutputRow,
  type OutputView,
  outputView,
  reuseRows,
  reveal,
  rowKey,
  strayOf,
  taskDetail,
  type Viewer,
} from "./model.ts";
import { PaneActions, RowView } from "./rows.tsx";
import { type AnswerQuestion, answerOn } from "./answer.ts";
import { createJumper, type Jumper, realTimers } from "./jump.ts";
import { ownTask, type OutputSubject } from "./subject.ts";
import { type StrayVerdict, type TabVerdicts, usePaneVerdicts } from "./verdicts.ts";

const useNow = () => {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);

    return () => clearInterval(timer);
  }, []);

  return now;
};

const Strip = ({ view }: { readonly view: OutputView }) => {
  const styles = useStyles();
  const { colours } = useTheme();

  const { strip } = view;

  // Hidden from assistive tech: the rows carry every Task and its state.
  if (strip.kind === "bar")
    return (
      <View style={styles.bar} accessibilityElementsHidden importantForAccessibility="no">
        {strip.parts.map((p) => (
          <View
            key={p.tone}
            style={{ flex: p.share, backgroundColor: segmentColour(colours, p.tone, null) }}
          />
        ))}
      </View>
    );

  return (
    <View style={styles.strip} accessibilityElementsHidden importantForAccessibility="no">
      {strip.segments.map((s) => (
        <View
          key={s.id}
          style={[styles.segment, { backgroundColor: segmentColour(colours, s.tone, s.harness) }]}
        />
      ))}
    </View>
  );
};

interface HeaderProps {
  readonly view: OutputView;
  readonly role: Viewer["role"];
  readonly compact: boolean;
  readonly onLead: (() => void) | null;
  readonly onAttention: (taskId: string) => void;
}

const Header = ({ view, role, compact, onLead, onAttention }: HeaderProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const showLedBy = !compact || role !== "lead";

  return (
    <View style={styles.header}>
      <View style={styles.titleLine}>
        <Text maxFontSizeMultiplier={CHROME_TEXT_SCALE} style={styles.name} numberOfLines={1}>
          {view.name}
        </Text>
        {showLedBy ? (
          <Pressable
            disabled={onLead === null}
            onPress={onLead ?? undefined}
            accessibilityRole={onLead === null ? "text" : "link"}
            style={styles.ledBy}
          >
            <Text style={styles.sub} numberOfLines={1}>
              {view.ledBy} · {view.state}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {view.strip.kind === "segments" && view.strip.segments.length === 0 ? null : (
        <Strip view={view} />
      )}
      <View style={styles.facts}>
        <Text style={styles.accepted}>
          {view.accepted}
          {compact ? "" : <Text style={styles.runtime}>{`  ${view.runtime}`}</Text>}
        </Text>
        {view.attention === null ? null : (
          <Pressable
            accessibilityRole="button"
            onPress={() => view.attention && onAttention(view.attention.taskId)}
            style={styles.chip}
          >
            <View style={[styles.chipDot, { backgroundColor: colours.needsYou }]} />
            <Text style={styles.chipText} numberOfLines={1}>
              {view.attention.text}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
};

/** A replaced claim's edit must not overwrite the kept answer on the Task's new claim. */
const StrayActions = ({ verdict }: { readonly verdict: StrayVerdict }) => {
  const [unsent, onUnsent] = useState<Unsent | null>(null);

  return <PaneActions claim={null} verdicts={{ ...verdict, unsent, onUnsent }} />;
};

/** Verdicts whose row moved on or is folded away, each on the claim it was for. */
const Undelivered = ({ strays }: { readonly strays: ReadonlyArray<StrayVerdict> }) => {
  const styles = useStyles();

  if (strays.length === 0) return null;

  return (
    <View style={styles.strays}>
      {strays.map((verdict) => (
        <View key={verdict.delivery.key} style={styles.stray}>
          <Text style={styles.strayTitle} numberOfLines={1}>
            {verdict.delivery.input.taskId} · claim {verdict.delivery.input.head}
          </Text>
          <StrayActions verdict={verdict} />
        </View>
      ))}
    </View>
  );
};

interface LiveProps {
  readonly source: ConstellationSource;
  readonly stale?: string | null;
  readonly subject: OutputSubject;
  readonly compact: boolean;
  /** Null where there's no Host to answer. */
  readonly verdicts: TabVerdicts | null;
  /** Answers a worker's question on the graph's Host. */
  readonly onAnswer: AnswerQuestion | null;
  readonly onOpenLead: (() => void) | null;
  /** Opens an Agent Session on its own Host: a Worker's may not be the graph's. */
  readonly onOpenSession: ((hostId: string, sessionId: string) => void) | null;
}

const edgeOf = (n: number, count: number) => {
  if (count === 1) return "both";

  if (n === 0) return "first";

  return n === count - 1 ? "last" : null;
};

const NONE: ReadonlyArray<never> = [];

/** The rows last shown and the view rows they came from. */
interface Kept {
  readonly from: ReadonlyArray<OutputRow>;
  readonly rows: ReadonlyArray<OutputRow>;
}

/** Scrolls to a Task's row by id, through every fold and row change (jump.ts). */
const useJump = (
  list: { readonly current: FlatList<OutputRow> | null },
  rows: ReadonlyArray<OutputRow>
) => {
  const shown = useRef(rows);
  const made = useRef<Jumper | null>(null);

  // Made on first use, from handlers and effects only.
  const jumper = useCallback(
    () => (made.current ??= createJumper(list, shown, realTimers)),
    [list]
  );

  useEffect(() => {
    shown.current = rows;
    made.current?.rowsChanged();
  }, [rows]);
  useEffect(() => () => made.current?.cancel(), []);

  return jumper;
};

/** The tab on a live constellation. */
export const ConstellationTabView = ({
  source,
  stale = null,
  subject,
  compact,
  verdicts: tabVerdicts,
  onAnswer,
  onOpenLead,
  onOpenSession,
}: LiveProps) => {
  const styles = useStyles();
  const now = useNow();
  const list = useRef<FlatList<OutputRow>>(null);
  const [opened, setOpened] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [picked, setPicked] = useState<string | null | undefined>(undefined);

  const own =
    subject.viewer.role === "worker"
      ? ownTask(source.constellation.attempts, subject.viewer.sessionId)
      : null;

  const viewer = useMemo(() => ({ ...subject.viewer, taskId: own }), [subject.viewer, own]);

  const view = useMemo(
    () => outputView(source, viewer, subject.leadTitle, now, opened),
    [source, viewer, subject.leadTitle, now, opened]
  );

  // Unchanged rows keep their objects across liveness ticks, so their memoised views skip.
  const [kept, setKept] = useState<Kept>({ from: NONE, rows: NONE });
  const rows = kept.from === view.rows ? kept.rows : reuseRows(kept.rows, view.rows);

  if (kept.from !== view.rows) setKept({ from: view.rows, rows });

  const openId = picked === undefined ? view.initial : picked;
  const lead = subject.viewer.role === "lead" ? null : onOpenLead;
  const jump = useJump(list, rows);

  const onAttention = (taskId: string) => {
    setOpened((m) => reveal(source, m, taskId));
    setPicked(taskId);
    jump().jump(taskId);
  };

  const onOpen = useCallback(
    (id: string) =>
      setPicked((was) => ((was === undefined ? view.initial : was) === id ? null : id)),
    [view.initial]
  );

  const onToggle = useCallback(
    (name: string) =>
      setOpened((m) => {
        const row = view.rows.find((r) => r.kind === "group" && r.name === name);

        return new Map(m).set(name, !(row?.kind === "group" && row.open));
      }),
    [view.rows]
  );

  const renderItem = ({ item, index }: { readonly item: OutputRow; readonly index: number }) => {
    const edge = edgeOf(index, rows.length);

    if (item.kind === "group")
      return <RowView kind="group" row={item} onToggle={onToggle} edge={edge} />;

    if (item.kind === "loop")
      return <RowView kind="loop" row={item} narrow={compact} edge={edge} />;
    const open = openId === item.id;

    const verdicts =
      tabVerdicts === null ? null : tabVerdicts.forRow(item, claimIdentityOf(source, item.id));

    const ask = open ? askOf(source, item.id) : null;

    return (
      <RowView
        kind="task"
        edge={edge}
        row={item}
        open={open}
        narrow={compact}
        onOpen={onOpen}
        claim={open ? claimOf(source, item) : null}
        details={open ? taskDetail(source, item.id, viewer) : NONE}
        verdicts={open || verdicts?.delivery != null ? verdicts : null}
        ask={ask}
        slot={taskKey(subject.hostId, subject.constellationId, item.id)}
        here={ask !== null && ask.sessionId === subject.viewer.sessionId}
        onAnswer={onAnswer}
        onOpenSession={onOpenSession}
      />
    );
  };

  const strays =
    tabVerdicts === null
      ? NONE
      : strayOf(
          tabVerdicts.undelivered,
          rows,
          (row) => tabVerdicts.forRow(row, claimIdentityOf(source, row.id)).delivery
        );

  return (
    <FlatList
      ref={list}
      style={styles.fill}
      contentContainerStyle={styles.content}
      data={rows}
      keyExtractor={rowKey}
      renderItem={renderItem}
      extraData={renderItem}
      initialNumToRender={24}
      windowSize={9}
      ListHeaderComponentStyle={styles.headerGap}
      ListHeaderComponent={
        <View style={styles.header}>
          <Header
            view={view}
            role={subject.viewer.role}
            compact={compact}
            onLead={lead}
            onAttention={onAttention}
          />
          {stale === null ? null : <Text style={styles.sub}>{stale}</Text>}
          <Undelivered strays={strays} />
        </View>
      }
      ListEmptyComponent={
        <Text style={styles.note}>No tasks yet. The lead maps them before it dispatches.</Text>
      }
      onScrollToIndexFailed={(info) => jump().failed(info)}
    />
  );
};

const Live = ({
  connection,
  ...props
}: Omit<LiveProps, "source" | "verdicts" | "onAnswer"> & {
  readonly connection: HostConnection;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const shown = useConstellationShown(connection, props.subject.constellationId);
  const verdicts = usePaneVerdicts(connection, props.subject.constellationId);

  const onAnswer = useMemo(
    () => answerOn(connection, props.subject.constellationId),
    [connection, props.subject.constellationId]
  );

  return ConstellationShown.$match(shown, {
    Loading: () => (
      <View style={styles.waiting}>
        <ActivityIndicator color={colours.textSubtle} />
        <Text style={styles.note}>Loading the constellation…</Text>
      </View>
    ),
    Waiting: ({ line }) => <Text style={styles.note}>{line}</Text>,
    Refused: ({ message }) => <Text style={styles.note}>{message}</Text>,
    Live: ({ followed, stale }) => (
      <ConstellationTabView
        key={`${connection.hostId}/${props.subject.constellationId}`}
        {...props}
        source={followed.source}
        stale={stale}
        verdicts={verdicts}
        onAnswer={onAnswer}
      />
    ),
  });
};

export interface ConstellationTabProps {
  readonly connection: HostConnection | null;
  readonly subject: OutputSubject;
  readonly compact: boolean;
  readonly onOpenLead: (() => void) | null;
  /** Opens an Agent Session on its Host: a Worker's own, the Lead's from the subject. */
  readonly onOpenSession: ((hostId: string, sessionId: string) => void) | null;
}

/** The thread beside it keeps Back, so every state here is content only (RV0 finding 3). */
export const ConstellationTab = ({ connection, ...props }: ConstellationTabProps) => {
  const styles = useStyles();

  if (connection === null)
    return <Text style={styles.note}>This host isn't linked to this iPhone.</Text>;

  return <Live connection={connection} {...props} />;
};

const useStyles = themedStyles((c) => ({
  fill: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 24 },
  headerGap: { marginBottom: 14 },
  header: { gap: 10 },
  titleLine: { flexDirection: "row", alignItems: "baseline", gap: 10, flexWrap: "wrap" },
  name: { ...mobileType.title, fontSize: 20, lineHeight: 26, color: c.textStrong, flexShrink: 1 },
  ledBy: { flexShrink: 1 },
  sub: { ...mobileType.subhead, color: c.textSubtle },
  strip: { flexDirection: "row", gap: 2, height: 4 },
  segment: { flex: 1, height: 4, borderRadius: 1 },
  bar: { flexDirection: "row", height: 4, borderRadius: 2, overflow: "hidden" },
  facts: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  accepted: { ...mobileType.command, color: c.textDefault },
  runtime: { color: c.textSubtle },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
    minHeight: 32,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: c.needsYouFill,
  },
  chipDot: { width: 6, height: 6, borderRadius: 3 },
  chipText: { ...mobileType.subhead, color: c.needsYouText, flexShrink: 1 },
  strays: { gap: 8 },
  stray: {
    gap: 6,
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: c.hairline,
    backgroundColor: c.panel,
  },
  strayTitle: { ...mobileType.label, color: c.textStrong },
  note: { ...mobileType.footnote, color: c.textSubtle, padding: 16 },
  waiting: { flexDirection: "row", alignItems: "center", paddingLeft: 16 },
}));
