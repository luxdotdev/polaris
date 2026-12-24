/**
 * Review's frame: the header, the scrolling body, and the action bar over its foot. The bar floats
 * inside the body's own box, because an absolute view ignores the padding that makes room for the
 * keyboard: placed straight in the keyboard view, Send back's field sat under it.
 */
import type { ReactNode } from "react";
import { KeyboardAvoidingView, View, type ViewStyle } from "react-native";

const FILL: ViewStyle = { flex: 1 };

export const ReviewFrame = ({
  style,
  windowTop,
  header,
  body,
  bar,
  children,
}: {
  readonly style: ReadonlyArray<ViewStyle>;
  /** How far down the window the frame starts: the keyboard is measured from the window's top. */
  readonly windowTop: number;
  readonly header: ReactNode;
  readonly body: ReactNode;
  readonly bar: ReactNode;
  /** The file viewer and sheets, which cover the whole frame. */
  readonly children?: ReactNode;
}) => (
  <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={windowTop} style={style}>
    {header}
    <View style={FILL}>
      {body}
      {bar}
    </View>
    {children}
  </KeyboardAvoidingView>
);
