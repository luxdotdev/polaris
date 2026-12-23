/**
 * A worker's question to the user on its open row, answered in place as the Desktop App's Needs
 * you does: Answer, the field, "Send to {task}". Opening the worker's session is secondary.
 */
import { mobileType } from "@polaris/ui/tokens";
import { useEffect, useRef } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { useKept } from "../../duo/kept.ts";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import type { AnswerQuestion } from "./answer.ts";
import { ANSWERED, askKey, askSlotView, type ClosedAsk, type Held } from "./askState.ts";
import { answering, heldAnswers } from "./askStore.ts";
import type { Ask } from "./model.ts";

export interface AskSlotProps {
  /** The Task's key across Hosts (`taskKey`), which keeps its answer while the row is folded. */
  readonly slot: string;
  /** The live question, or null once it closed. */
  readonly ask: Ask | null;
  readonly taskId: string;
  /** The viewer is the worker that asked. */
  readonly here: boolean;
  readonly onAnswer: AnswerQuestion | null;
  readonly onOpenSession: ((hostId: string, sessionId: string) => void) | null;
}

interface FieldProps {
  readonly taskId: string;
  readonly held: Held;
  readonly onText: (text: string) => void;
  readonly onSend: () => void;
  readonly onCancel: () => void;
}

const AnswerField = ({ taskId, held, onText, onSend, onCancel }: FieldProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const sending = held.step.kind === "sending";
  const ready = held.text.trim() !== "" && !sending;

  return (
    <View style={styles.answering}>
      <TextInput
        style={styles.input}
        value={held.text}
        onChangeText={onText}
        accessibilityLabel={`Answer ${taskId}`}
        placeholder="Your answer"
        placeholderTextColor={colours.textSubtle}
        autoFocus
        multiline
        editable={!sending}
      />
      {held.step.kind === "typing" && held.step.error !== null ? (
        <Text style={[styles.caption, { color: colours.failedText }]}>
          Couldn't answer: {held.step.error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready }}
          disabled={!ready}
          onPress={onSend}
          style={[styles.primary, !ready && styles.off]}
        >
          <Text style={styles.primaryText}>{sending ? "Sending…" : `Send to ${taskId}`}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={sending}
          onPress={onCancel}
          style={styles.ghost}
        >
          <Text style={styles.ghostText}>Cancel</Text>
        </Pressable>
        <Text style={styles.caption}>the lead is told</Text>
      </View>
    </View>
  );
};

const Question = ({ text }: { readonly text: string }) => {
  const styles = useStyles();
  const { colours } = useTheme();

  return (
    <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.text}>
      <Text style={{ color: colours.needsYouText }}>Asks · </Text>
      {text}
    </Text>
  );
};

/** A question that closed under the user's answer: what became of it, and Dismiss. */
const ClosedBlock = ({
  closed,
  onDismiss,
}: {
  readonly closed: ClosedAsk;
  readonly onDismiss: () => void;
}) => {
  const styles = useStyles();

  return (
    <View style={styles.block}>
      <Question text={closed.ask.text} />
      <View style={styles.actions}>
        <Text style={styles.caption}>{closed.note}</Text>
        {closed.waiting ? null : (
          <Pressable accessibilityRole="button" onPress={onDismiss} style={styles.ghost}>
            <Text style={styles.ghostText}>Dismiss</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
};

interface AskBlockProps extends Omit<AskSlotProps, "ask" | "slot"> {
  readonly ask: Ask;
  readonly held: Held | null;
  readonly onBegin: () => void;
  readonly field: Omit<FieldProps, "taskId" | "held">;
}

/** One live question; the slot keys it by Attempt and question, so nothing carries over. */
const AskBlock = ({
  ask,
  taskId,
  here,
  onAnswer,
  onOpenSession,
  held,
  onBegin,
  field,
}: AskBlockProps) => {
  const styles = useStyles();
  const open = !here && onOpenSession !== null ? onOpenSession : null;

  return (
    <View style={styles.block}>
      <Question text={ask.text} />
      {held?.step.kind === "sent" ? <Text style={styles.caption}>{ANSWERED}</Text> : null}
      {onAnswer !== null && held !== null && held.step.kind !== "sent" ? (
        <AnswerField taskId={taskId} held={held} {...field} />
      ) : null}
      {held === null ? (
        <View style={styles.actions}>
          {onAnswer === null ? null : (
            <Pressable accessibilityRole="button" onPress={onBegin} style={styles.primary}>
              <Text style={styles.primaryText}>Answer</Text>
            </Pressable>
          )}
          {open === null ? null : (
            <Pressable
              accessibilityRole="button"
              onPress={() => open(ask.hostId, ask.sessionId)}
              style={styles.ghost}
            >
              <Text style={styles.ghostText}>Open {taskId}'s session</Text>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
};

const answers = answering(heldAnswers);

/**
 * A row's question to the user. The answer is held by the question's identity: when the live
 * question changes or closes, the old one says what became of the answer, and the next starts clean.
 */
export const AskSlot = ({ slot, ...props }: AskSlotProps) => {
  const { ask, onAnswer } = props;
  const [all] = useKept(heldAnswers);
  const view = askSlotView(all.get(slot) ?? null, ask);
  const live = useRef(ask);

  useEffect(() => {
    live.current = ask;
  }, [ask]);
  useEffect(() => () => answers.folded(slot, live.current), [slot]);

  const field = {
    onText: (text: string) => answers.type(slot, text),
    onSend: () => {
      if (onAnswer !== null) void answers.send(slot, ask, onAnswer);
    },
    onCancel: () => answers.drop(slot),
  };

  return (
    <>
      {view.closed === null ? null : (
        <ClosedBlock closed={view.closed} onDismiss={() => answers.drop(slot)} />
      )}
      {view.live === null ? null : (
        <AskBlock
          key={askKey(view.live.ask)}
          {...props}
          ask={view.live.ask}
          held={view.live.held}
          onBegin={() => view.live && answers.begin(slot, view.live.ask)}
          field={field}
        />
      )}
    </>
  );
};

const useStyles = themedStyles((c) => ({
  block: { paddingLeft: 62, paddingTop: 6, paddingBottom: 4, gap: 8 },
  text: { ...mobileType.callout, color: c.textDefault },
  answering: { gap: 6 },
  input: {
    ...mobileType.callout,
    minHeight: 56,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: c.hairline,
    backgroundColor: c.well,
    color: c.textStrong,
  },
  actions: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 },
  primary: {
    minHeight: 44,
    paddingHorizontal: 16,
    borderRadius: 22,
    justifyContent: "center",
    backgroundColor: c.needsYouFill,
  },
  primaryText: { ...mobileType.label, color: c.needsYouText },
  off: { opacity: 0.5 },
  ghost: { minHeight: 44, paddingHorizontal: 12, justifyContent: "center" },
  ghostText: { ...mobileType.label, color: c.textDefault },
  caption: { ...mobileType.footnote, color: c.textSubtle },
}));
