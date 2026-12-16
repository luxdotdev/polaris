/** Keeps a sheet body's focused field in view once the keyboard shrinks the body (F5b). */
import { type ComponentRef, useCallback, useEffect, useRef } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  TextInput,
} from "react-native";
import { revealOffset } from "./keyboard.ts";

export const useRevealFocused = (overlap: number) => {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const offset = useRef(0);
  const viewport = useRef(0);
  const covered = useRef(overlap > 0);

  const reveal = useCallback(() => {
    const scroll = scrollRef.current;
    const field = TextInput.State.currentlyFocusedInput();
    const content = scroll?.getInnerViewRef();

    if (scroll == null || field == null || content == null) return;
    field.measureLayout(
      content,
      (_x, top, _width, height) => {
        const to = revealOffset(
          { top, height },
          { offset: offset.current, viewport: viewport.current }
        );

        if (to !== null) scroll.scrollTo({ y: to, animated: true });
      },
      // A field outside the body (the pinned footer's) is never under the keyboard.
      () => undefined
    );
  }, []);

  useEffect(() => {
    covered.current = overlap > 0;

    if (overlap > 0) reveal();
  }, [overlap, reveal]);

  // The body's new height lands after the padding: reveal against it.
  const onLayout = useCallback(
    (event: LayoutChangeEvent) => {
      viewport.current = event.nativeEvent.layout.height;

      if (covered.current) reveal();
    },
    [reveal]
  );

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);

  return { scrollRef, onLayout, onScroll };
};
