/**
 * A session row that swipes (ADR 0145): Pin under the leading edge, Archive under the trailing
 * one, each the row's own menu item. VoiceOver reaches both through its actions rotor.
 */
import { mobileType } from "@polaris/ui/tokens";
import { type ReactNode, useRef } from "react";
import { type AccessibilityActionEvent, Pressable, Text, View } from "react-native";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import type { MenuAction, MenuItem } from "../../menus/index.ts";
import { haptics } from "../../motion/haptics.ts";
import { themedStyles } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { rotorActions, type SwipeActions } from "./swipe.ts";

const ACTION_WIDTH = 84;

const Action = ({
  item,
  onPress,
}: {
  readonly item: MenuItem;
  readonly onPress: (item: MenuItem) => void;
}) => {
  const styles = useStyles();

  return (
    // VoiceOver reaches it through the row's actions rotor: drawn behind every row, it stays hidden.
    <Pressable
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onPress={() => onPress(item)}
      style={({ pressed }) => [styles.action, pressed ? styles.pressed : null]}
    >
      <Text maxFontSizeMultiplier={CHROME_TEXT_SCALE} numberOfLines={1} style={styles.label}>
        {item.title}
      </Text>
    </Pressable>
  );
};

export const SwipeRow = ({
  actions,
  onAction,
  children,
}: {
  readonly actions: SwipeActions;
  readonly onAction: (action: MenuAction) => void;
  readonly children: ReactNode;
}) => {
  const swipeable = useRef<SwipeableMethods>(null);
  const { leading, trailing } = actions;

  if (leading === null && trailing === null) return children;

  const choose = (item: MenuItem) => {
    swipeable.current?.close();
    onAction(item.action);
  };

  const onRotor = ({ nativeEvent }: AccessibilityActionEvent) => {
    const item = [leading, trailing].find((entry) => entry?.id === nativeEvent.actionName);

    if (item != null) onAction(item.action);
  };

  return (
    <ReanimatedSwipeable
      ref={swipeable}
      friction={1.5}
      leftThreshold={ACTION_WIDTH / 2}
      rightThreshold={ACTION_WIDTH / 2}
      overshootLeft={false}
      overshootRight={false}
      onSwipeableWillOpen={haptics.select}
      {...(leading === null
        ? {}
        : { renderLeftActions: () => <Action item={leading} onPress={choose} /> })}
      {...(trailing === null
        ? {}
        : { renderRightActions: () => <Action item={trailing} onPress={choose} /> })}
    >
      <View accessibilityActions={rotorActions(actions)} onAccessibilityAction={onRotor}>
        {children}
      </View>
    </ReanimatedSwipeable>
  );
};

/** A raised well beside the row, its title in the row's own type: no signal colour (DESIGN.md). */
const useStyles = themedStyles((colours) => ({
  action: {
    width: ACTION_WIDTH,
    marginHorizontal: 6,
    borderRadius: 14,
    backgroundColor: colours.raised,
    borderColor: colours.hairline,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { transform: [{ scale: 0.97 }] },
  label: { ...mobileType.subhead, color: colours.textStrong },
}));
