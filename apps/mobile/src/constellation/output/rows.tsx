/**
 * The Constellation tab's rows (Desktop App rows.tsx, narrowed): glyph, id, title, "← deps" and
 * the state word, a caption line, and an open row's claim or facts (MR-3a, MR-3c). In a narrow
 * pane the state word moves below the title; checks collapse to "2 checks passed".
 * Each row is its own slice of the card, so the tab can virtualise them.
 */
import { mobileFont, mobileType } from "@polaris/ui/tokens";
import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import { type MobileColours, themedStyles, useTheme } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { haptics } from "../../motion/index.ts";
import { verdictHandlers, verdictViewOf } from "../verdictView.ts";
import { HandedClaimActions } from "../claim.tsx";
import { GroupGlyph, TaskGlyph } from "../glyphs.tsx";
import type { Check, GroupRow, TaskRow, Tone } from "../model.ts";
import type { AnswerQuestion } from "./answer.ts";
import { AskSlot } from "./ask.tsx";
import type { LoopChip } from "./loop.ts";
import type { PaneVerdicts } from "./verdicts.ts";
import {
  type Ask,
  checksMark,
  type ClaimView,
  type LoopRow,
  openedParts,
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
  question,
  row,
  narrow,
}: {
  readonly claim: ClaimView;
  /** The claim's own question, unless the live one below answers it. */
  readonly question: string | null;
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
      {question === null ? null : (
        <Text style={styles.summary}>
          <Text style={{ color: colours.needsYouText }}>Question </Text>
          {question}
        </Text>
      )}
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

/** The same choice and answer as the rail. Only the claim sheet sends Accept immediately. */
export const PaneActions = ({
  claim,
  verdicts,
}: {
  readonly claim: TaskRow["handed"];
  readonly verdicts: PaneVerdicts;
}) => {
  const { delivery, unsent, onUnsent, cancel, send } = verdicts;
  const view = verdictViewOf({ claim, delivery, unsent, acceptSends: false });

  const on = verdictHandlers({
    view,
    unsent,
    onUnsent,
    onCancel: cancel,
    onVerdict: (verdict, reply) => {
      if (verdict === "accept") haptics.approve();
      send(verdict, reply);
    },
  });

  return <HandedClaimActions bare claim={claim} view={view} on={on} />;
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
  /** The Task's key across Hosts, which keeps its answer. */
  readonly slot: string;
  readonly here: boolean;
  readonly onAnswer: AnswerQuestion | null;
  /** Opens a session on its own Host: a Worker's may not be the graph's. */
  readonly onOpenSession: ((hostId: string, sessionId: string) => void) | null;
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
  slot,
  here,
  onAnswer,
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
        {narrow && !handed ? (
          <Text style={[styles.caption, { color: wordColour(colours, row.tone) }]}>
            {row.stateWord}
          </Text>
        ) : null}
        <Caption row={row} />
      </View>
      {open ? (
        <Opened
          row={row}
          narrow={narrow}
          claim={claim}
          details={details}
          ask={ask}
          slot={slot}
          here={here}
          onAnswer={onAnswer}
          onOpenSession={onOpenSession}
        />
      ) : null}
      {verdicts !== null && verdictShown(row, open, delivery) ? (
        <View style={styles.actions}>
          <PaneActions claim={row.handed} verdicts={verdicts} />
        </View>
      ) : null}
    </View>
  );
};

/** An open row's claim, its live question to the user (handed or not), or its facts. */
const Opened = ({
  row,
  narrow,
  claim,
  details,
  ask,
  slot,
  here,
  onAnswer,
  onOpenSession,
}: Pick<
  TaskRowProps,
  "row" | "narrow" | "claim" | "details" | "ask" | "slot" | "here" | "onAnswer" | "onOpenSession"
>) => {
  const parts = openedParts(claim, ask);

  return (
    <>
      {claim === null ? null : (
        <ClaimBlock claim={claim} question={parts.claimQuestion} row={row} narrow={narrow} />
      )}
      <AskSlot
        slot={slot}
        ask={parts.ask}
        taskId={row.id}
        here={here}
        onAnswer={onAnswer}
        onOpenSession={onOpenSession}
      />
      {claim === null && details.length > 0 ? <Details details={details} /> : null}
    </>
  );
};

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

/** The exit condition in its own words; ✓ once it held, "· not met" when it stopped short. */
const LoopCondition = ({ chip }: { readonly chip: LoopChip }) => {
  const styles = useStyles();

  return (
    <View style={styles.chip}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.chipText}>
        {chip.met ? (
          <Text accessibilityLabel="met" style={styles.met}>
            ✓{" "}
          </Text>
        ) : null}
        {chip.parts.map((part, i) => (
          <Text key={part.text} style={part.code ? styles.chipCode : null}>
            {i === 0 ? "" : " "}
            {part.text}
          </Text>
        ))}
        {chip.notMet ? <Text style={styles.notMet}> · not met</Text> : null}
      </Text>
    </View>
  );
};

const LoopRowView = ({ row, narrow }: { readonly row: LoopRow; readonly narrow: boolean }) => {
  const styles = useStyles();

  return (
    <View style={styles.row}>
      <View style={styles.line}>
        <Text style={styles.loopGlyph}>↻</Text>
        <Text style={styles.id}>{row.id}</Text>
        <Text style={styles.title} numberOfLines={1}>
          Loop · {row.title}
        </Text>
        {narrow ? null : <Text style={styles.round}>{row.round}</Text>}
      </View>
      <LoopCondition chip={row.chip} />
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
  detail: { flexDirection: "row", gap: 12 },
  detailLabel: { ...mobileType.subhead, width: 76, color: c.textSubtle },
  detailValue: { ...mobileType.subhead, flex: 1, color: c.textDefault },
  groupName: { ...mobileType.label, flexShrink: 0, maxWidth: 160, color: c.textStrong },
  groupTally: { ...mobileType.callout, flex: 1, color: c.textSubtle, textAlign: "right" },
  loopGlyph: { width: 16, textAlign: "center", color: c.textSubtle },
  round: { ...mobileType.index, color: c.textSubtle },
  chip: {
    alignSelf: "flex-start",
    marginLeft: 26,
    marginBottom: 2,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.hairline,
  },
  chipText: { ...mobileType.footnote, color: c.textDefault },
  chipCode: { fontFamily: mobileFont.mono, color: c.textStrong },
  met: { color: c.acceptedText },
  notMet: { color: c.textSubtle },
}));
