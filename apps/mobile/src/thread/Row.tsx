/**
 * One row of the thread (MX-E, ENG-1660): reply text on the open ground, a message, and the Desktop
 * App's activity rows (icon · verb · what it touched · chevron); a finished Turn's long-press menu.
 */
import type { Attachment, CelestialBody, HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { Match } from "effect";
import { memo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { Thumbnails } from "../attachments/index.ts";
import { Celestial } from "../celestial";
import { Markdown } from "../markdown/index.ts";
import { type BubbleState, BubbleFootnote, useBubbleTreatment } from "../states/thread.tsx";
import { commentMenu, LongPressMenu, type MenuAction, turnMenu } from "../menus/index.ts";
import type { ForkOffer } from "../runtime/deviceMay.ts";
import { promptMessage } from "../shared/commands.ts";
import {
  CarriedCards,
  carriedComments,
  MessageCommentsLine,
  PromptByline,
  StepCommentCount,
} from "../shared/RowParts.tsx";
import type { RowSharing } from "../shared/useSharedThread.ts";
import { messageAnchor } from "../shared/commands.ts";
import { type MobileColours, themedStyles } from "../theme/index.ts";
import { stepSubject, type ThreadRow, type TurnFacts, turnHeading } from "./rows.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { SubagentRow } from "./SubagentRow.tsx";
import { VisualizationCard } from "../visualization/index.ts";

// The arrow defers `makeStyles`, which is defined at the foot of the module.
const useStyles = themedStyles((colours) => makeStyles(colours));

type Styles = ReturnType<typeof useStyles>;

/** The Critical diamond: an 8pt square turned 45°. */
export const Diamond = () => <View style={useStyles().diamond} />;

/** Activity rows sit on the ground as the Desktop App's do; the last of a group spaces the next item. */
const activityOf = (styles: Styles, row: { readonly last: boolean }) => [
  styles.activity,
  row.last ? styles.activityLast : null,
];

/** Finished calls folded into one line (DESIGN.md, Tool runs): a faint check, the summary, a chevron. */
const Run = ({
  row,
  onToggle,
}: {
  readonly row: Extract<ThreadRow, { kind: "run" }>;
  readonly onToggle: (key: string) => void;
}) => {
  const styles = useStyles();

  return (
    <View style={activityOf(styles, row)}>
      <Pressable
        style={styles.step}
        onPress={() => onToggle(row.key)}
        accessibilityRole="button"
        accessibilityState={{ expanded: row.open }}
        accessibilityLabel={row.summary}
      >
        <Text style={styles.check}>✓</Text>
        <Text style={styles.verb} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {row.summary}
        </Text>
        <Text style={[styles.chevron, row.open ? styles.chevronOpen : null]}>›</Text>
      </Pressable>
    </View>
  );
};

/** Watch Turns folded to one quiet line with a chevron (ADR 0124); tapping shows them in full. */
const Watch = ({
  row,
  onToggle,
}: {
  readonly row: Extract<ThreadRow, { kind: "watch" }>;
  readonly onToggle: (key: string) => void;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      style={styles.watch}
      onPress={() => onToggle(row.key)}
      accessibilityRole="button"
      accessibilityState={{ expanded: row.open }}
      accessibilityLabel={row.summary}
    >
      <Text style={styles.quiet} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {row.summary}
      </Text>
      <Text style={[styles.chevron, row.open ? styles.chevronOpen : null]}>›</Text>
    </Pressable>
  );
};

/** What a tapped step or finding puts in focus, for the iPhone Duo's second half (D6). */
export interface ThreadFocus {
  readonly key: string;
  readonly turnId: string;
  readonly kind: "step" | "finding";
  readonly label: string;
  readonly paths: ReadonlyArray<string>;
}

/** The session's celestial, which works beside the step in flight. */
export interface RowSession {
  readonly hostId: string;
  readonly sessionId: string;
  readonly body: CelestialBody;
  readonly harness: HarnessKind;
  /** Whether the Turn menu's Fork from here works from this phone. */
  readonly forks: ForkOffer;
  /** The Host stops one Subagent for this phone (`mayStopSubagents`), where its Harness can. */
  readonly stopsSubagents: boolean;
  /** The thread has caught up on the live connection, so a Subagent's row is current. */
  readonly caughtUp: boolean;
}

const StepMark = ({
  row,
  session,
}: {
  readonly row: Extract<ThreadRow, { kind: "step" }>;
  readonly session: RowSession | undefined;
}) => {
  const styles = useStyles();

  if (row.tone === "active" && session !== undefined)
    return (
      <View style={styles.markSlot}>
        <Celestial body={session.body} harness={session.harness} size={16} working />
      </View>
    );

  return (
    <Text style={[styles.check, row.tone === "failed" ? styles.failed : null]}>
      {row.tone === "failed" ? "✕" : "✓"}
    </Text>
  );
};

const TONE_WORDS = { done: "done", active: "running", failed: "failed" } as const;

/** "bun test, exit 137": what VoiceOver reads for a step, instead of its ✓ or ✕ glyph. */
const stepLabel = (row: Extract<ThreadRow, { kind: "step" }>) =>
  `${row.label}, ${row.detail === "" ? TONE_WORDS[row.tone] : row.detail}`;

const Step = ({
  row,
  critical,
  focused,
  onFocus,
  session,
  sharing,
}: {
  readonly row: Extract<ThreadRow, { kind: "step" }>;
  readonly critical: boolean;
  readonly focused: boolean;
  readonly onFocus: ((focus: ThreadFocus) => void) | undefined;
  readonly session: RowSession | undefined;
  readonly sharing: RowSharing | undefined;
}) => {
  const styles = useStyles();

  const subject = stepSubject(row);
  const active = row.tone === "active";

  return (
    <View style={activityOf(styles, row)}>
      <Pressable
        disabled={onFocus === undefined}
        onPress={() =>
          onFocus?.({
            key: row.key,
            turnId: row.turnId,
            kind: "step",
            label: row.label,
            paths: row.paths,
          })
        }
        accessibilityLabel={stepLabel(row)}
        accessibilityRole={onFocus === undefined ? undefined : "button"}
        accessibilityState={onFocus === undefined ? undefined : { selected: focused }}
        style={[styles.step, active ? styles.stepLive : null, focused ? styles.stepFocused : null]}
      >
        <StepMark row={row} session={session} />
        <Text
          style={[styles.verb, active ? styles.verbLive : null]}
          numberOfLines={1}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {row.verb}
        </Text>
        {subject === "" ? null : (
          <Text
            style={styles.subject}
            numberOfLines={1}
            ellipsizeMode="middle"
            maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
          >
            {subject}
          </Text>
        )}
        {critical ? <Diamond /> : null}
        <StepCommentCount
          turnId={row.turnId}
          paths={row.paths}
          label={row.label}
          sharing={sharing}
        />
        {row.detail === "" ? null : (
          <Text
            style={row.tone === "failed" ? styles.stepFailed : styles.stepDetail}
            maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
          >
            {row.detail}
          </Text>
        )}
        {onFocus === undefined ? null : <Text style={styles.chevron}>›</Text>}
      </Pressable>
    </View>
  );
};

export interface RowProps {
  readonly row: ThreadRow;
  /** Paths an open Critical finding is in. */
  readonly criticalPaths: ReadonlySet<string>;
  /** Opens or folds a run, by its key. */
  readonly onToggle: (key: string) => void;
  /** Makes step rows pressable; the iPhone Duo's second half follows them. */
  readonly onFocus?: ((focus: ThreadFocus) => void) | undefined;
  readonly focused?: boolean;
  /** Takes a steer that didn't land back into the composer, by its id. */
  readonly onEditSteer?: ((id: string) => void) | undefined;
  /** Sends a failed Turn again, by its id. */
  readonly onSendAgain?: ((id: string) => void) | undefined;
  /** The Host's name, for "Queued · sends when <host> is back". */
  readonly hostName?: string;
  /** The session's Host, which holds the images its messages carried. */
  readonly hostId: string;
  /** The session, for the step in flight and a finished Turn's menu. */
  readonly session?: RowSession | undefined;
  /** Runs what a finished Turn's long-press menu chose. */
  readonly onMenuAction?: ((action: MenuAction) => void) | undefined;
  /** Visualization ids a later one replaces. */
  readonly revised?: ReadonlySet<string>;
  /** Row keys of the Visualizations that may hold a live WebView. */
  readonly liveFrames?: ReadonlySet<string>;
  /** The Host is away: what the thread last knew as working holds still. */
  readonly away: boolean;
  /** A shared session's bylines and Comments; undefined in one never shared. */
  readonly sharing?: RowSharing | undefined;
}

const NONE: ReadonlySet<string> = new Set();

const Bubble = ({
  text,
  note,
  hostId,
  attachments = [],
  faded = false,
  failed = false,
}: {
  readonly text: string;
  readonly note: string | null;
  readonly hostId: string;
  readonly attachments?: ReadonlyArray<Attachment>;
  readonly faded?: boolean;
  readonly failed?: boolean;
}) => {
  const styles = useStyles();

  return (
    <View style={styles.promptLine}>
      <Thumbnails hostId={hostId} attachments={attachments} />
      {text.trim() === "" ? null : (
        <View style={styles.prompt}>
          <Text style={[styles.promptText, faded && styles.faded]} selectable>
            {text}
          </Text>
        </View>
      )}
      {note === null ? null : (
        <Text style={[styles.note, failed ? styles.noteFailed : null]}>{note}</Text>
      )}
    </View>
  );
};

/** A shared session's prompt (SS6): its byline, then the Comments it carried and its own words. */
const SharedPrompt = ({
  row,
  hostId,
  sharing,
}: {
  readonly row: Extract<ThreadRow, { kind: "prompt" }>;
  readonly hostId: string;
  readonly sharing: RowSharing;
}) => {
  const styles = useStyles();
  const text = promptMessage(row.text, carriedComments(row.commentIds, sharing.comments));

  return (
    <View style={styles.promptLine}>
      <PromptByline actor={row.actor} turnId={row.turnId} sharing={sharing} />
      <Thumbnails hostId={hostId} attachments={row.attachments} />
      <View style={[styles.prompt, styles.sharedPrompt]}>
        <CarriedCards ids={row.commentIds} sharing={sharing} />
        {text.trim() === "" ? null : (
          <Text style={styles.promptText} selectable>
            {text}
          </Text>
        )}
      </View>
    </View>
  );
};

/** A Turn on its way (MX-AV): queued under its bubble while the Host is away, or failed and outlined. */
const SendBubble = ({
  row,
  hostId,
  hostName,
  onSendAgain,
}: {
  readonly row: Extract<ThreadRow, { kind: "send" }>;
  readonly hostId: string;
  readonly hostName: string;
  readonly onSendAgain: ((id: string) => void) | undefined;
}) => {
  const styles = useStyles();
  const { waiting } = row;

  const state =
    waiting === null
      ? null
      : Match.value(waiting).pipe(
          Match.discriminatorsExhaustive("kind")({
            queued: (): BubbleState => ({ kind: "queued", host: hostName }),
            failed: ({ error }): BubbleState => ({
              kind: "failed",
              message: error,
              onSendAgain: () => onSendAgain?.(row.id),
            }),
          })
        );

  const treatment = useBubbleTreatment(state);

  return (
    <View style={styles.promptLine}>
      <Thumbnails hostId={hostId} attachments={row.attachments} />
      {row.text.trim() === "" ? null : (
        <View style={[styles.prompt, treatment.view]}>
          <Text
            style={[styles.promptText, waiting === null && styles.faded, treatment.text]}
            selectable
          >
            {row.text}
          </Text>
        </View>
      )}
      <BubbleFootnote state={state} />
    </View>
  );
};

/** Its Turn's menu around a finished Turn's text, headed by what the Turn did (MX-J). */
const TurnMenu = ({
  turn,
  session,
  onMenuAction,
  onComment,
  viewer,
  children,
}: {
  readonly turn: TurnFacts | null;
  readonly session: RowSession | undefined;
  readonly onMenuAction: ((action: MenuAction) => void) | undefined;
  /** In a shared session, the message's Comment item. */
  readonly onComment?: (() => void) | undefined;
  /** Who is looking: a Teammate's menu leaves out what only the owner may do. */
  readonly viewer?: "owner" | "teammate" | undefined;
  readonly children: ReactNode;
}) => {
  const turned = turn !== null && session !== undefined && onMenuAction !== undefined;

  const menu = [
    ...(turned ? turnMenu(session, turn, viewer) : []),
    ...(onComment ? commentMenu : []),
  ];

  if (menu.length === 0) return children;

  return (
    <LongPressMenu
      menu={menu}
      title={
        turn === null
          ? ""
          : [turnHeading(turn), turn.receipt].filter((line) => line !== "").join("\n")
      }
      card
      onAction={(action) => (action.kind === "comment" ? onComment?.() : onMenuAction?.(action))}
    >
      {children}
    </LongPressMenu>
  );
};

const Reply = ({
  row,
  session,
  onMenuAction,
  sharing,
}: {
  readonly row: Extract<ThreadRow, { kind: "reply" }>;
  readonly session: RowSession | undefined;
  readonly onMenuAction: ((action: MenuAction) => void) | undefined;
  readonly sharing: RowSharing | undefined;
}) => {
  const styles = useStyles();

  return (
    <TurnMenu
      turn={row.turn}
      session={session}
      onMenuAction={onMenuAction}
      viewer={sharing?.viewer.kind}
      onComment={
        sharing === undefined
          ? undefined
          : () =>
              sharing.onComment({
                anchor: messageAnchor(row.turnId, row.itemId, row.text),
                quote: row.text,
              })
      }
    >
      <View style={styles.reply}>
        <Markdown text={row.text} />
        {sharing === undefined ? null : (
          <MessageCommentsLine
            turnId={row.turnId}
            itemId={row.itemId}
            text={row.text}
            sharing={sharing}
          />
        )}
      </View>
    </TurnMenu>
  );
};

const RowView = ({
  row,
  criticalPaths,
  onToggle,
  onFocus,
  focused = false,
  onEditSteer,
  onSendAgain,
  hostId,
  hostName = "the host",
  session,
  onMenuAction,
  revised = NONE,
  liveFrames = NONE,
  sharing,
  away,
}: RowProps) => {
  const styles = useStyles();

  switch (row.kind) {
    case "prompt":
      return sharing === undefined ? (
        <Bubble text={row.text} note={null} hostId={hostId} attachments={row.attachments} />
      ) : (
        <SharedPrompt row={row} hostId={hostId} sharing={sharing} />
      );
    case "quiet":
      return (
        <Text
          style={[styles.quiet, row.ends ? styles.turnEnd : styles.opens]}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        >
          {row.text}
        </Text>
      );
    case "steered":
      return (
        <Bubble
          text={row.text}
          note="Steered this turn"
          hostId={hostId}
          attachments={row.attachments}
        />
      );
    case "outgoing":
      return row.failed ? (
        <Pressable
          onPress={() => onEditSteer?.(row.id)}
          accessibilityRole="button"
          accessibilityHint="Puts the message back in the composer"
        >
          <Bubble
            text={row.text}
            note={row.note}
            hostId={hostId}
            attachments={row.attachments}
            faded
            failed
          />
        </Pressable>
      ) : (
        <Bubble
          text={row.text}
          note={row.note}
          hostId={hostId}
          attachments={row.attachments}
          faded
        />
      );
    case "send":
      return <SendBubble row={row} hostId={hostId} hostName={hostName} onSendAgain={onSendAgain} />;
    case "reply":
      return <Reply row={row} session={session} onMenuAction={onMenuAction} sharing={sharing} />;
    case "error":
      return <Text style={[styles.message, styles.error]}>{row.text}</Text>;
    case "run":
      return <Run row={row} onToggle={onToggle} />;
    case "watch":
      return <Watch row={row} onToggle={onToggle} />;
    case "visualization":
      return (
        <VisualizationCard
          visualization={row.visualization}
          revised={revised.has(row.visualization.id)}
          live={liveFrames.has(row.key)}
          session={session}
        />
      );
    case "subagent":
      return (
        <SubagentRow
          line={row.subagent}
          hostId={hostId}
          parentHarness={session?.harness}
          away={away}
          parent={session}
          teammate={sharing?.viewer.kind === "teammate"}
          onAction={onMenuAction}
        />
      );
    case "step":
      return (
        <Step
          row={row}
          critical={row.paths.some((path) => criticalPaths.has(path))}
          focused={focused}
          onFocus={onFocus}
          session={session}
          sharing={sharing}
        />
      );
  }
};

export const Row = memo(RowView);

/** Space between items of a Turn, and after a Turn's end (MX-E). */
const ITEM_GAP = 8;

const TURN_GAP = 18;

const makeStyles = (colours: MobileColours) =>
  ({
    diamond: {
      width: 6,
      height: 6,
      margin: 1,
      backgroundColor: colours.severityCritical,
      transform: [{ rotate: "45deg" }],
    },
    promptLine: { alignItems: "flex-end", gap: 4, paddingLeft: 56, marginBottom: TURN_GAP },
    faded: { color: colours.textSubtle },
    note: { ...mobileType.footnote, color: colours.textSubtle, marginHorizontal: 4 },
    noteFailed: { color: colours.failedText },
    prompt: {
      backgroundColor: colours.raised,
      borderWidth: 1,
      borderColor: colours.hairline,
      borderRadius: 18,
      borderBottomRightRadius: 6,
      paddingVertical: 10,
      paddingHorizontal: 14,
    },
    promptText: { ...mobileType.callout, lineHeight: 20, color: colours.textStrong },
    sharedPrompt: { gap: 8 },
    message: { ...mobileType.callout, color: colours.textDefault },
    reply: { paddingHorizontal: 6, marginBottom: ITEM_GAP, gap: 8 },
    turnEnd: { marginBottom: TURN_GAP },
    opens: { marginBottom: ITEM_GAP },
    quiet: { ...mobileType.footnote, color: colours.textSubtle, paddingHorizontal: 6 },
    watch: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", minHeight: 32 },
    error: { color: colours.failedText, paddingHorizontal: 6, marginBottom: ITEM_GAP },
    activity: { paddingHorizontal: 6 },
    activityLast: { marginBottom: ITEM_GAP },
    step: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30 },
    // The step in flight: a soft well around it, as the Desktop App's live row (MR-1a).
    stepLive: {
      backgroundColor: colours.raised,
      borderRadius: 10,
      marginHorizontal: -6,
      paddingHorizontal: 6,
    },
    stepFocused: {
      backgroundColor: colours.raised,
      borderRadius: 10,
      borderLeftWidth: 2,
      borderLeftColor: colours.starlight,
      marginHorizontal: -8,
      paddingHorizontal: 6,
    },
    markSlot: { width: 16, alignItems: "center" },
    check: { ...mobileType.footnote, color: colours.textSubtle, width: 16, textAlign: "center" },
    failed: { color: colours.failedText },
    verb: { ...mobileType.footnote, fontWeight: "500", color: colours.textSubtle, flexShrink: 0 },
    verbLive: { color: colours.textStrong },
    subject: { ...mobileType.index, color: colours.textSubtle, flexShrink: 1 },
    stepDetail: { ...mobileType.index, color: colours.textSubtle },
    stepFailed: { ...mobileType.index, color: colours.failedText },
    chevron: { ...mobileType.subhead, color: colours.textFaint },
    chevronOpen: { transform: [{ rotate: "90deg" }] },
  }) as const;
