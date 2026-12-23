/**
 * Beside a new session's composer, keyboard up or down: why Send is off. The chosen Harness's setup
 * (the Desktop App's `SetupNote`) and Check again, a Host's Connection State, or the reason in a line.
 */
import { mobileType } from "@polaris/ui/tokens";
import { Match } from "effect";
import { Pressable, Text, View } from "react-native";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import type { Blocker as BlockerState } from "./start.ts";

const Action = ({
  label,
  testID,
  onPress,
}: {
  readonly label: string;
  readonly testID: string;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();

  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={8}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [styles.action, pressed ? styles.pressed : null]}
    >
      <Text style={styles.actionLabel} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {label}
      </Text>
    </Pressable>
  );
};

export const Blocker = ({
  blocker,
  typing,
  onCheckAgain,
  onPlace,
}: {
  readonly blocker: BlockerState | null;
  /** Keyboard up: the no-harness panel and the fork row are collapsed; a line stands in for each. */
  readonly typing: boolean;
  readonly onCheckAgain: () => void;
  readonly onPlace: () => void;
}) => {
  const styles = useStyles();

  if (blocker === null) return null;

  if (!typing && (blocker.kind === "none-ready" || blocker.kind === "fork")) return null;

  const action = Match.value(blocker.kind).pipe(
    Match.when("host", () => (
      <Action label="Choose another host" testID="blocker-place" onPress={onPlace} />
    )),
    Match.when("workspace", () => (
      <Action label="Choose another workspace" testID="blocker-place" onPress={onPlace} />
    )),
    Match.whenOr("line", "fork", () => null),
    Match.orElse(() => (
      <Action label="Check again" testID="blocker-check-again" onPress={onCheckAgain} />
    ))
  );

  return (
    <View style={styles.box} testID={`blocker-${blocker.kind}`} accessibilityLiveRegion="polite">
      <View style={styles.text}>
        <Text style={styles.line} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {blocker.line}
        </Text>
        {blocker.kind === "setup" && blocker.detail !== null ? (
          <Text style={styles.detail} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
            {blocker.detail}
          </Text>
        ) : null}
      </View>
      {action}
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  box: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.raised,
  },
  text: { flex: 1, minWidth: 0, gap: 4 },
  line: { ...mobileType.callout, color: colours.textDefault },
  detail: { ...mobileType.footnote, color: colours.textSubtle },
  action: {
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { transform: [{ scale: 0.97 }] },
  actionLabel: { ...mobileType.subhead, fontWeight: "500", color: colours.textStrong },
}));
