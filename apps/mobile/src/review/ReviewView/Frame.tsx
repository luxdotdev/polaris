/**
 * Review's frame: the header, the scrolling body, and the action bar over its foot. The bar floats
 * inside the body's own box, because an absolute view ignores the padding that makes room for the
 * keyboard: placed straight in the keyboard view, Send back's field sat under it. It makes room only
 * while its own reply is open: the keyboard of a thread above it isn't Review's (ENG-1791).
 */
import { type ReactNode, useCallback, useState } from "react";
import { KeyboardAvoidingView, type LayoutChangeEvent, View, type ViewStyle } from "react-native";
import { replyAlone } from "./room.ts";

const FILL: ViewStyle = { flex: 1 };

export interface ReviewFrameProps {
  readonly style: ReadonlyArray<ViewStyle>;
  /** How far down the window the frame starts: the keyboard is measured from the window's top. */
  readonly windowTop: number;
  /** Send back's reply is open. */
  readonly replying: boolean;
  readonly header: ReactNode;
  readonly body: ReactNode;
  /** The action bar; `alone` when only its reply fits over the keyboard. */
  readonly bar: (alone: boolean) => ReactNode;
  /** The file viewer and sheets, which cover the whole frame. */
  readonly children?: ReactNode;
}

export const ReviewFrame = ({
  style,
  windowTop,
  replying,
  header,
  body,
  bar,
  children,
}: ReviewFrameProps) => {
  const [room, setRoom] = useState<number | null>(null);

  const onLayout = useCallback(
    (event: LayoutChangeEvent) => setRoom(event.nativeEvent.layout.height),
    []
  );

  const alone = replyAlone({ replying, room });

  return (
    <KeyboardAvoidingView
      behavior="padding"
      enabled={replying}
      keyboardVerticalOffset={windowTop}
      style={style}
    >
      <View style={FILL} onLayout={onLayout}>
        {alone ? null : header}
        <View style={FILL}>
          {body}
          {bar(alone)}
        </View>
      </View>
      {children}
    </KeyboardAvoidingView>
  );
};
