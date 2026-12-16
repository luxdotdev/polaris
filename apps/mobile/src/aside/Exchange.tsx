/**
 * One question and its answer in the Aside sheet: the question's bubble, who answered when it
 * isn't the session's Harness, the answer as it streams, how it ended, and Bring into session.
 */
import type { AsideEntry, HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { Pressable, Text, View } from "react-native";
import { Markdown } from "../markdown/index.ts";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE, CONTROL_TEXT_SCALE } from "../theme/textScale.ts";
import { answererLine, canBringIn, endedLine } from "./model.ts";
import { SectionHeader } from "../typography/SectionHeader.tsx";

export interface ExchangeProps {
  readonly entry: AsideEntry;
  readonly sessionHarness: HarnessKind;
  /** Null hides Bring into session (a Host that's away). */
  readonly onBringIn: ((entry: AsideEntry) => void) | null;
}

const Ended = ({ entry }: { readonly entry: AsideEntry }) => {
  const styles = useStyles();
  const line = endedLine(entry);

  return line === null ? null : (
    <Text
      maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      style={entry.status === "failed" ? styles.failed : styles.stopped}
    >
      {line}
    </Text>
  );
};

const Reading = () => {
  const styles = useStyles();

  return (
    <View style={styles.reading}>
      <View style={styles.dot} />
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.readingText}>
        Reading the session…
      </Text>
    </View>
  );
};

/** A question on its way to the Host, until the session's fold shows it answering. */
export const Pending = ({ question }: { readonly question: string }) => {
  const styles = useStyles();

  return (
    <View style={styles.exchange}>
      <View style={styles.questionRow}>
        <View style={styles.bubble}>
          <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.question}>
            {question}
          </Text>
        </View>
      </View>
      <View style={styles.reading}>
        <View style={styles.dot} />
        <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.readingText}>
          Asking…
        </Text>
      </View>
    </View>
  );
};

export const Exchange = ({ entry, sessionHarness, onBringIn }: ExchangeProps) => {
  const styles = useStyles();
  const streaming = entry.status === "answering";

  return (
    <View style={styles.exchange}>
      <View style={styles.questionRow}>
        <View style={styles.bubble}>
          <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.question}>
            {entry.question}
          </Text>
        </View>
      </View>
      <View style={styles.answer}>
        <SectionHeader numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {answererLine(entry, sessionHarness)}
        </SectionHeader>
        {entry.answer === "" ? null : <Markdown text={entry.answer} />}
        {streaming && entry.answer === "" ? <Reading /> : null}
        <Ended entry={entry} />
        {onBringIn === null || !canBringIn(entry) ? null : (
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            style={({ pressed }) => [styles.bringIn, pressed && styles.pressed]}
            onPress={() => onBringIn(entry)}
          >
            <Text maxFontSizeMultiplier={CONTROL_TEXT_SCALE} style={styles.bringInText}>
              Bring into session
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  exchange: { gap: 14, paddingTop: 4 },
  questionRow: { flexDirection: "row", justifyContent: "flex-end" },
  bubble: {
    maxWidth: "80%",
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 6,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.raised,
  },
  question: { ...mobileType.callout, color: colours.textStrong },
  answer: { gap: 8, paddingRight: 24 },
  reading: { flexDirection: "row", alignItems: "center", gap: 8 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colours.textSubtle },
  readingText: { ...mobileType.subhead, lineHeight: 20, flex: 1, color: colours.textSubtle },
  failed: { ...mobileType.footnote, color: colours.failedText },
  stopped: { ...mobileType.footnote, color: colours.textSubtle },
  bringIn: {
    alignSelf: "flex-start",
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.raised,
  },
  bringInText: { ...mobileType.footnote, fontWeight: "500", color: colours.textDefault },
  pressed: { transform: [{ scale: 0.97 }] },
}));
