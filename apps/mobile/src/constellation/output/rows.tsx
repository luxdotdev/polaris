/**
 * The Constellation tab's rows (Desktop App rows.tsx, narrowed): glyph, id, title, "← deps" and
 * the state word, a caption line, and an open row's claim or facts (MR-3a, MR-3c). In a narrow
 * pane the state word drops and the glyph carries state; checks collapse to "2 checks passed".
 * Each row is its own slice of the card, so the tab can virtualise them.
 */
import { mobileFont, mobileType } from "@polaris/ui/tokens";
import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import { type MobileColours, themedStyles, useTheme } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { HandedClaimActions } from "../claim.tsx";
import { GroupGlyph, TaskGlyph } from "../glyphs.tsx";
import type { Check, GroupRow, TaskRow, Tone } from "../model.ts";
import type { PaneVerdicts } from "./verdicts.ts";
import {
  type Ask,
  checksMark,
  type ClaimView,
  type LoopRow,
  type TaskDetail,
  verdictShown,
} from "./model.ts";

export const idColour = (colours: MobileColours, tone: Tone): string => {
  if (tone === "needs-you") return colours.needsYouText;

  if (tone === "done") return colours.acceptedText;

  return tone === "failed" ? colours.failedText : colours.textSubtle;
};

const wordColour = (colours: MobileColours, tone: Tone): string => {
  if (tone === "ended" || tone === "waiting") return colours.textSubtle;

  return tone === "working" || tone === "review" || tone === "blocked"
    ? colours.textDefault
    : idColour(colours, tone);
};

/** "2 checks passed", or what failed or was only reported beside it. */
export const checksSummary = (checks: ReadonlyArray<Check>): string => {
  const count = (result: Check["result"]) => checks.filter((c) => c.result === result).length;
  const n = (k: number, word: string) => `${k} ${k === 1 ? "check" : "checks"} ${word}`;

  return [
    count("passed") > 0 ? n(count("passed"), "passed") : null,
    count("failed") > 0 ? n(count("failed"), "failed") : null,
    count("reported") > 0 ? n(count("reported"), "reported") : null,
  ]
    .filter((p) => p !== null)
    .join(" · ");
};

const MARK: Readonly<Record<Check["result"], string>> = { passed: "✓", failed: "✗", reported: "○" };

const Checks = ({
  checks,
  narrow,
}: {
  readonly checks: ReadonlyArray<Check>;
  readonly narrow: boolean;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const tone = (r: Check["result"]) => (r === "failed" ? colours.failedText : colours.textSubtle);

  if (checks.length === 0) return <Text style={styles.caption}>no checks</Text>;

  if (narrow) {
    const worst = checksMark(checks);

    return (
      <Text style={[styles.command, { color: tone(worst) }]}>
        {MARK[worst]} {checksSummary(checks)}
      </Text>
    );
  }

  return (
    <View>
      {checks.map((c, n) => (
        <Text key={`${c.label}${n}`} style={[styles.command, { color: tone(c.result) }]}>
          {MARK[c.result]} {c.label}
        </Text>
      ))}
    </View>
  );
};

const ClaimBlock = ({
  claim,
  row,
  narrow,
}: {
  readonly claim: ClaimView;
  readonly row: TaskRow;
  readonly narrow: boolean;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const checks = row.handed?.checks ?? (row.second?.kind === "claim" ? row.second.checks : []);

  return (
    <View style={styles.open}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.summary}>
        {claim.summary}
      </Text>
      <Checks checks={checks} narrow={narrow} />
      {row.handed?.question == null ? null : (
        <Text style={styles.summary}>
          <Text style={{ color: colours.needsYouText }}>Question </Text>
          {row.handed.question}
        </Text>
      )}
    </View>
  );
};

/** A worker's question to the user, and where to answer it: its own Agent Session. */
const AskBlock = ({
  ask,
  taskId,
  here,
  onOpenSession,
}: {
  readonly ask: Ask;
  readonly taskId: string;
  readonly here: boolean;
  readonly onOpenSession: ((sessionId: string) => void) | null;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <View style={styles.open}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.summary}>
        <Text style={{ color: colours.needsYouText }}>Asks · </Text>
        {ask.text}
      </Text>
      {here ? <Text style={styles.caption}>Answer it in this session's thread.</Text> : null}
      {!here && onOpenSession !== null ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpenSession(ask.sessionId)}
          style={styles.answer}
        >
          <Text style={styles.answerText}>Answer in {taskId}'s session</Text>
        </Pressable>
      ) : null}
    </View>
  );
};

const Details = ({ details }: { readonly details: ReadonlyArray<TaskDetail> }) => {
  const styles = useStyles();

  return (
    <View style={styles.open}>
      {details.map((d) => (
        <View key={d.label} style={styles.detail}>
          <Text style={styles.detailLabel}>{d.label}</Text>
          <Text style={styles.detailValue} numberOfLines={1} ellipsizeMode="middle">
            {d.value}
          </Text>
        </View>
      ))}
    </View>
  );
};

const Caption = ({ row }: { readonly row: TaskRow }) => {
  const styles = useStyles();
  const { second } = row;

  if (second === null || second.kind === "claim") return null;

  if (second.kind === "activity")
    return (
      <Text style={styles.command} numberOfLines={1}>
        $ {second.command}
      </Text>
    );

  return (
    <Text style={styles.caption} numberOfLines={2}>
      {second.kind === "after" ? `after ${second.ids}` : second.text}
    </Text>
  );
};

export interface TaskRowProps {
  readonly row: TaskRow & { readonly stateWord: string };
  readonly open: boolean;
  readonly narrow: boolean;
  readonly onOpen: (taskId: string) => void;
  readonly claim: ClaimView | null;
  readonly details: ReadonlyArray<TaskDetail>;
  /** Null unless the row is open or a verdict on it is still on its way. */
  readonly verdicts: PaneVerdicts | null;
  readonly ask: Ask | null;
  readonly here: boolean;
  readonly onOpenSession: ((sessionId: string) => void) | null;
}

const TaskRowView = ({
  row,
  open,
  narrow,
  onOpen,
  claim,
  details,
  verdicts,
  ask,
  here,
  onOpenSession,
}: TaskRowProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const handed = row.handed !== null;
  const delivery = verdicts?.delivery ?? null;

  return (
    <View
      style={[
        styles.row,
        open && (handed ? styles.handedOpen : styles.selected),
        { marginLeft: Math.min(row.depth, 3) * 12 },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${row.id} ${row.title}, ${row.stateWord}`}
        onPress={() => onOpen(row.id)}
        style={styles.line}
      >
        <TaskGlyph tone={row.tone} harness={row.harness} gate={row.gate} />
        <Text style={[styles.id, { color: idColour(colours, row.tone) }]}>{row.id}</Text>
        <Text style={styles.title} numberOfLines={1}>
          {row.gate ? `Gate · ${row.title}` : row.title}
        </Text>
        {row.also.length === 0 ? null : (
          <Text style={styles.also} numberOfLines={1}>
            ← {row.also.map((d) => d.id).join(", ")}
          </Text>
        )}
        {narrow && !handed ? null : (
          <Text style={[styles.word, { color: wordColour(colours, row.tone) }]} numberOfLines={1}>
            {handed ? "Claim" : row.stateWord}
          </Text>
        )}
      </Pressable>
      <View style={styles.indent}>
        <Caption row={row} />
      </View>
      {open ? (
        <Opened
          row={row}
          narrow={narrow}
          claim={claim}
          details={details}
          ask={ask}
          here={here}
          onOpenSession={onOpenSession}
        />
      ) : null}
      {verdicts !== null && verdictShown(row, open, delivery) ? (
        <View style={styles.actions}>
          <HandedClaimActions
            bare
            claim={row.handed}
            delivery={delivery}
            onVerdict={verdicts.send}
            onCancel={verdicts.cancel}
            unsent={verdicts.unsent}
            onUnsent={verdicts.onUnsent}
          />
        </View>
      ) : null}
    </View>
  );
};

/** An open row's claim, its question to the user, or its facts. */
const Opened = ({
  row,
  narrow,
  claim,
  details,
  ask,
  here,
  onOpenSession,
}: Pick<
  TaskRowProps,
  "row" | "narrow" | "claim" | "details" | "ask" | "here" | "onOpenSession"
>) => (
  <>
    {claim === null ? null : <ClaimBlock claim={claim} row={row} narrow={narrow} />}
    {row.handed === null && ask !== null ? (
      <AskBlock ask={ask} taskId={row.id} here={here} onOpenSession={onOpenSession} />
    ) : null}
    {claim === null && details.length > 0 ? <Details details={details} /> : null}
  </>
);

const GroupRowView = ({
  row,
  onPress,
}: {
  readonly row: GroupRow;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();

  const parts = [
    row.needsYou > 0 ? `${row.needsYou} needs you` : null,
    row.review > 0 ? `${row.review} in review` : null,
    row.working > 0 ? `${row.working} working` : null,
    row.done > 0 ? `${row.done} done` : null,
  ].filter((p) => p !== null);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: row.open }}
      onPress={onPress}
      style={[styles.row, styles.line]}
    >
      <GroupGlyph finished={row.finished} />
      <Text style={styles.groupName} numberOfLines={1}>
        {row.name}
      </Text>
      <Text style={styles.groupTally} numberOfLines={1}>
        {parts.join(" · ")}
        {row.open ? "" : " · show"}
      </Text>
    </Pressable>
  );
};

const LoopRowView = ({ row, narrow }: { readonly row: LoopRow; readonly narrow: boolean }) => {
  const styles = useStyles();

  return (
    <View style={[styles.row, styles.line]}>
      <Text style={styles.loopGlyph}>↻</Text>
      <Text style={styles.id}>{row.id}</Text>
      <Text style={styles.title} numberOfLines={1}>
        Loop · {row.title}
      </Text>
      {narrow ? null : <Text style={styles.round}>{row.round}</Text>}
    </View>
  );
};

export type RowViewProps =
  | { readonly kind: "group"; readonly row: GroupRow; readonly onToggle: (name: string) => void }
  | { readonly kind: "loop"; readonly row: LoopRow; readonly narrow: boolean }
  | ({ readonly kind: "task" } & TaskRowProps);

/** One rail row, memoised: an unchanged row with unchanged props skips its render. */
export const RowView = memo(
  (props: RowViewProps & { readonly edge: "first" | "last" | "both" | null }) => {
    const styles = useStyles();

    const body = (() => {
      if (props.kind === "group")
        return <GroupRowView row={props.row} onPress={() => props.onToggle(props.row.name)} />;

      if (props.kind === "loop") return <LoopRowView row={props.row} narrow={props.narrow} />;

      return <TaskRowView {...props} />;
    })();

    return (
      <View
        style={[
          styles.card,
          (props.edge === "first" || props.edge === "both") && styles.cardTop,
          (props.edge === "last" || props.edge === "both") && styles.cardBottom,
        ]}
      >
        {body}
      </View>
    );
  }
);

const useStyles = themedStyles((c) => ({
  card: {
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: c.hairline,
    backgroundColor: c.panel,
    paddingHorizontal: 6,
  },
  cardTop: { borderTopWidth: 1, borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingTop: 6 },
  cardBottom: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: 16,
    borderBottomRightRadius: 16,
    paddingBottom: 6,
  },
  row: { borderRadius: 12, paddingHorizontal: 8, paddingVertical: 6, minHeight: 44 },
  selected: { backgroundColor: c.raised },
  handedOpen: { borderWidth: 1, borderColor: c.needsYouFill, backgroundColor: c.raised },
  line: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 32 },
  indent: { paddingLeft: 62 },
  id: { ...mobileType.index, width: 32, color: c.textSubtle },
  title: { ...mobileType.callout, flex: 1, minWidth: 0, color: c.textDefault },
  also: { ...mobileType.index, flexShrink: 1, color: c.textSubtle },
  word: { ...mobileType.callout, flexShrink: 0, maxWidth: 140, textAlign: "right" },
  caption: { ...mobileType.footnote, color: c.textSubtle },
  command: { ...mobileType.index, fontFamily: mobileFont.mono, color: c.textSubtle },
  open: { paddingLeft: 62, paddingTop: 6, paddingBottom: 4, gap: 8 },
  actions: { paddingLeft: 62, paddingTop: 2, paddingBottom: 4 },
  summary: { ...mobileType.callout, color: c.textDefault },
  answer: {
    alignSelf: "flex-start",
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    justifyContent: "center",
    backgroundColor: c.needsYouFill,
  },
  answerText: { ...mobileType.label, color: c.needsYouText },
  detail: { flexDirection: "row", gap: 12 },
  detailLabel: { ...mobileType.subhead, width: 76, color: c.textSubtle },
  detailValue: { ...mobileType.subhead, flex: 1, color: c.textDefault },
  groupName: { ...mobileType.label, flexShrink: 0, maxWidth: 160, color: c.textStrong },
  groupTally: { ...mobileType.callout, flex: 1, color: c.textSubtle, textAlign: "right" },
  loopGlyph: { width: 16, textAlign: "center", color: c.textSubtle },
  round: { ...mobileType.index, color: c.textSubtle },
}));
