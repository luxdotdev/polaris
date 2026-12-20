import { type StyleProp, View, type ViewStyle } from "react-native";

/** A single background shape. No children, actions, or forwarded props can inherit its fade. */
export const Decoration = ({
  alpha,
  style,
}: {
  readonly alpha: number;
  readonly style: StyleProp<ViewStyle>;
  readonly children?: never;
}) => <View accessible={false} pointerEvents="none" style={[style, { opacity: alpha }]} />;
