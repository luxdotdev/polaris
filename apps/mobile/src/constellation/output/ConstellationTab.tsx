/**
 * The Output's Constellation tab (MR-3a–3c), a port of the Desktop App's: the header with
 * "led by", the progress strip, "5/12 accepted" and the next thing that needs you, then the rows.
 * A worker's Output opens on its own Task; its "led by {lead}" goes back to the Lead.
 */
import { mobileType } from "@polaris/ui/tokens";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import type { HostConnection } from "../../runtime/hostConnection.ts";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { segmentColour } from "../glyphs.tsx";
import type { ConstellationSource } from "../model.ts";
import { useConstellation } from "../useConstellation.ts";
import { claimOf, type OutputView, outputView, taskDetail, type Viewer } from "./model.ts";
import { Rows } from "./rows.tsx";
import { ownTask, type OutputSubject } from "./subject.ts";
import { type PaneVerdicts, usePaneVerdicts } from "./verdicts.ts";
import type { TaskRow } from "../model.ts";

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

  // Hidden from assistive tech: the rows carry every Task and its state.
  return (
    <View style={styles.strip} accessibilityElementsHidden importantForAccessibility="no">
      {view.segments.map((s) => (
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
      {view.segments.length === 0 ? null : <Strip view={view} />}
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

interface LiveProps {
  readonly source: ConstellationSource;
  readonly subject: OutputSubject;
  readonly compact: boolean;
  readonly verdictsFor: ((row: TaskRow) => PaneVerdicts) | null;
  readonly onOpenLead: (() => void) | null;
}

/** The tab on a live constellation; `verdictsFor` is null where there's no Host to answer. */
export const ConstellationTabView = ({
  source,
  subject,
  compact,
  verdictsFor,
  onOpenLead,
}: LiveProps) => {
  const styles = useStyles();
  const now = useNow();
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

  const openId = picked === undefined ? view.initial : picked;
  const lead = subject.viewer.role === "lead" ? null : onOpenLead;

  return (
    <ScrollView style={styles.fill} contentContainerStyle={styles.content}>
      <Header
        view={view}
        role={subject.viewer.role}
        compact={compact}
        onLead={lead}
        onAttention={setPicked}
      />
      {view.rows.length === 0 ? (
        <Text style={styles.note}>No tasks yet. The lead maps them before it dispatches.</Text>
      ) : (
        <Rows
          rows={view.rows}
          openId={openId}
          narrow={compact}
          onOpen={(id) => setPicked(openId === id ? null : id)}
          onToggleGroup={(name) =>
            setOpened((m) => {
              const row = view.rows.find((r) => r.kind === "group" && r.name === name);

              return new Map(m).set(name, !(row?.kind === "group" && row.open));
            })
          }
          claimOf={(row) => claimOf(source, row)}
          detailsOf={(id) => taskDetail(source, id, viewer)}
          verdictsFor={(row) => (verdictsFor === null ? null : verdictsFor(row))}
        />
      )}
    </ScrollView>
  );
};

const Live = ({
  connection,
  ...props
}: Omit<LiveProps, "source" | "verdictsFor"> & { readonly connection: HostConnection }) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const feed = useConstellation(connection, props.subject.constellationId);
  const verdictsFor = usePaneVerdicts(connection, props.subject.constellationId);

  if (feed.kind === "failed") return <Text style={styles.note}>{feed.message}</Text>;

  if (feed.kind === "connecting")
    return (
      <View style={styles.waiting}>
        <ActivityIndicator color={colours.textSubtle} />
        <Text style={styles.note}>Loading the constellation…</Text>
      </View>
    );

  return <ConstellationTabView source={feed.source} verdictsFor={verdictsFor} {...props} />;
};

export interface ConstellationTabProps {
  readonly connection: HostConnection | null;
  readonly subject: OutputSubject;
  readonly compact: boolean;
  readonly onOpenLead: (() => void) | null;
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
  content: { paddingHorizontal: 16, paddingBottom: 24, gap: 14 },
  header: { gap: 10 },
  titleLine: { flexDirection: "row", alignItems: "baseline", gap: 10, flexWrap: "wrap" },
  name: { ...mobileType.title, fontSize: 20, lineHeight: 26, color: c.textStrong, flexShrink: 1 },
  ledBy: { flexShrink: 1 },
  sub: { ...mobileType.subhead, color: c.textSubtle },
  strip: { flexDirection: "row", gap: 2, height: 4 },
  segment: { flex: 1, height: 4, borderRadius: 1 },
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
  note: { ...mobileType.footnote, color: c.textSubtle, padding: 16 },
  waiting: { flexDirection: "row", alignItems: "center", paddingLeft: 16 },
}));
