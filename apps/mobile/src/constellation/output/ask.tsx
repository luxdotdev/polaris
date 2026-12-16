/**
 * A worker's question to the user on its open row, answered in place as the Desktop App's Needs
 * you does: Answer, the field, "Send to {task}". Opening the worker's session is secondary.
 */
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import type { AnswerQuestion } from "./answer.ts";
import type { Ask } from "./model.ts";

type Step =
  | { readonly kind: "idle" }
  | { readonly kind: "typing"; readonly error: string | null }
  | { readonly kind: "sending" }
  | { readonly kind: "sent" };

export interface AskBlockProps {
  readonly ask: Ask;
  readonly taskId: string;
  /** The viewer is the worker that asked. */
  readonly here: boolean;
  readonly onAnswer: AnswerQuestion | null;
  readonly onOpenSession: ((hostId: string, sessionId: string) => void) | null;
}

const AnswerField = ({
  ask,
  taskId,
  onAnswer,
  step,
  setStep,
}: Pick<AskBlockProps, "ask" | "taskId"> & {
  readonly onAnswer: AnswerQuestion;
  readonly step: Step;
  readonly setStep: (next: Step) => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const [text, setText] = useState("");
  const sending = step.kind === "sending";
  const ready = text.trim() !== "" && !sending;

  const send = async () => {
    setStep({ kind: "sending" });
    const error = await onAnswer(ask, text);

    setStep(error === null ? { kind: "sent" } : { kind: "typing", error });
  };

  return (
    <View style={styles.answering}>
      <TextInput
        style={styles.input}
        value={text}
        onChangeText={setText}
        accessibilityLabel={`Answer ${taskId}`}
        placeholder="Your answer"
        placeholderTextColor={colours.textSubtle}
        autoFocus
        multiline
        editable={!sending}
      />
      {step.kind === "typing" && step.error !== null ? (
        <Text style={[styles.caption, { color: colours.failedText }]}>
          Couldn't answer: {step.error}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready }}
          disabled={!ready}
          onPress={() => void send()}
          style={[styles.primary, !ready && styles.off]}
        >
          <Text style={styles.primaryText}>{sending ? "Sending…" : `Send to ${taskId}`}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={sending}
          onPress={() => setStep({ kind: "idle" })}
          style={styles.ghost}
        >
          <Text style={styles.ghostText}>Cancel</Text>
        </Pressable>
        <Text style={styles.caption}>the lead is told</Text>
      </View>
    </View>
  );
};

export const AskBlock = ({ ask, taskId, here, onAnswer, onOpenSession }: AskBlockProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const [step, setStep] = useState<Step>({ kind: "idle" });
  const open = !here && onOpenSession !== null ? onOpenSession : null;

  return (
    <View style={styles.block}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.text}>
        <Text style={{ color: colours.needsYouText }}>Asks · </Text>
        {ask.text}
      </Text>
      {step.kind === "sent" ? <Text style={styles.caption}>Answered.</Text> : null}
      {onAnswer !== null && (step.kind === "typing" || step.kind === "sending") ? (
        <AnswerField ask={ask} taskId={taskId} onAnswer={onAnswer} step={step} setStep={setStep} />
      ) : null}
      {step.kind === "idle" ? (
        <View style={styles.actions}>
          {onAnswer === null ? null : (
            <Pressable
              accessibilityRole="button"
              onPress={() => setStep({ kind: "typing", error: null })}
              style={styles.primary}
            >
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
