/**
 * The Aside sheet over a session's thread (CONTEXT.md: Aside; ADR 0125): the open Aside's
 * questions and answers as they stream, the cleared ones behind Earlier, and at the foot Clear,
 * a follow-up field (Stop while an answer arrives) and why the last ask didn't go.
 */
import type { AsideEntry, HarnessKind } from "@polaris/protocol";
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { SendButton } from "../composer/ControlRow.tsx";
import { haptics } from "../motion/index.ts";
import { InstrumentSheet, SheetHeader, StatusFooter } from "../sheet/index.tsx";
import { themedStyles, useTheme } from "../theme/index.ts";
import { harnessName } from "../thread/labels.ts";
import { CONTENT_TEXT_SCALE, CONTROL_TEXT_SCALE } from "../theme/textScale.ts";
import type { AsideState } from "./controller.ts";
import { Exchange } from "./Exchange.tsx";
import { type AsideView, clearedLine, failureLine, fieldPlaceholder } from "./model.ts";

export interface AsideSheetProps {
  readonly open: boolean;
  readonly view: AsideView;
  readonly state: AsideState;
  readonly sessionHarness: HarnessKind;
  readonly host: string;
  /** The Host is reconnecting: nothing can be asked, stopped or cleared. */
  readonly away: boolean;
  readonly onType: (text: string) => void;
  readonly onAsk: () => void;
  readonly onStop: (entry: AsideEntry) => void;
  readonly onClear: () => void;
  readonly onBringIn: (entry: AsideEntry) => void;
  readonly onClose: () => void;
}

const Chip = ({
  label,
  disabled = false,
  onPress,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.chip, disabled && styles.dim]}
      onPress={onPress}
    >
      <Text maxFontSizeMultiplier={CONTROL_TEXT_SCALE} numberOfLines={1} style={styles.chipText}>
        {label}
      </Text>
    </Pressable>
  );
};

/** What the foot says over the field: the Host away, or why the last call failed. */
const Notice = ({ props }: { readonly props: AsideSheetProps }) => {
  const styles = useStyles();
  const { failure } = props.state;
  let text: string | null = failure === null ? null : failureLine(failure, props.host);

  if (props.away) text = `Reconnecting to ${props.host}…`;

  return text === null ? null : (
    <Text
      maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      style={props.away ? styles.away : styles.failed}
      accessibilityLiveRegion="polite"
    >
      {text}
    </Text>
  );
};

const Foot = ({
  props,
  earlierShown,
  onEarlier,
}: {
  readonly props: AsideSheetProps;
  readonly earlierShown: boolean;
  readonly onEarlier: () => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const { view, state, away } = props;
  const answering = view.answering;
  const editable = !away && answering === null && !state.asking;
  const ready = editable && state.draft.trim() !== "";
  const hasOpen = view.open !== null && view.open.entries.length > 0;

  const press = () => {
    if (answering !== null) {
      haptics.stop();
      props.onStop(answering);
    } else if (ready) {
      haptics.send();
      props.onAsk();
    }
  };

  return (
    <View style={styles.foot}>
      <Notice props={props} />
      {view.earlier.length === 0 && !hasOpen ? null : (
        <View style={styles.chips}>
          {view.earlier.length === 0 ? null : (
            <Chip
              label={earlierShown ? "Hide earlier" : `Earlier · ${view.earlier.length}`}
              onPress={onEarlier}
            />
          )}
          {hasOpen ? <Chip label="Clear aside" disabled={away} onPress={props.onClear} /> : null}
        </View>
      )}
      <View style={styles.field}>
        <TextInput
          accessibilityLabel="Ask in the aside"
          editable={editable}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
          style={styles.input}
          value={state.draft}
          onChangeText={props.onType}
          placeholder={fieldPlaceholder({ away, answering: answering !== null, open: hasOpen })}
          placeholderTextColor={colours.textFaint}
          multiline
          submitBehavior="submit"
          returnKeyType="send"
          onSubmitEditing={press}
        />
        <SendButton
          stop={answering !== null}
          disabled={away || (answering === null && !ready)}
          label="Ask"
          onPress={press}
        />
      </View>
    </View>
  );
};

const Earlier = ({ props }: { readonly props: AsideSheetProps }) => {
  const styles = useStyles();

  return props.view.earlier.map((aside) => (
    <View key={aside.id} style={styles.earlier}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.cleared}>
        {clearedLine(aside).toUpperCase()}
      </Text>
      {aside.entries.map((entry) => (
        <Exchange
          key={entry.id}
          entry={entry}
          sessionHarness={props.sessionHarness}
          onBringIn={props.onBringIn}
        />
      ))}
    </View>
  ));
};

export const AsideSheet = (props: AsideSheetProps) => {
  const styles = useStyles();
  const [earlierShown, setEarlierShown] = useState(false);
  const entries = props.view.open?.entries ?? [];

  return (
    <InstrumentSheet open={props.open} onClose={props.onClose} detents={["medium", "large"]}>
      <SheetHeader
        title="Aside"
        subtitle={`Not sent to ${harnessName(props.sessionHarness)}`}
        onClose={props.onClose}
      />
      {earlierShown ? <Earlier props={props} /> : null}
      {entries.length === 0 ? (
        <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.empty}>
          Ask about this session without interrupting its turn. Answers stay here until you bring
          one into the session.
        </Text>
      ) : (
        entries.map((entry) => (
          <Exchange
            key={entry.id}
            entry={entry}
            sessionHarness={props.sessionHarness}
            onBringIn={props.onBringIn}
          />
        ))
      )}
      <StatusFooter>
        <Foot
          props={props}
          earlierShown={earlierShown}
          onEarlier={() => setEarlierShown((shown) => !shown)}
        />
      </StatusFooter>
    </InstrumentSheet>
  );
};

const useStyles = themedStyles((colours) => ({
  empty: { ...mobileType.callout, color: colours.textSubtle, paddingVertical: 8 },
  earlier: {
    gap: 10,
    paddingBottom: 14,
    marginBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: colours.hairline,
    opacity: 0.75,
  },
  cleared: {
    ...mobileType.index,
    fontSize: 11,
    lineHeight: 14,
    letterSpacing: 0.9,
    color: colours.textFaint,
  },
  foot: { flex: 1, gap: 10 },
  away: { ...mobileType.footnote, color: colours.textSubtle },
  failed: { ...mobileType.footnote, color: colours.failedText },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.raised,
  },
  chipText: { ...mobileType.footnote, fontWeight: "500", color: colours.textDefault },
  dim: { opacity: 0.4 },
  field: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingVertical: 6,
    paddingLeft: 16,
    paddingRight: 6,
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.raised,
  },
  input: {
    ...mobileType.callout,
    flex: 1,
    minHeight: 34,
    maxHeight: 120,
    paddingTop: 8,
    color: colours.textDefault,
  },
}));
