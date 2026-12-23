/** Keeps a sheet body's focused field in view above the keyboard (F5b, F5c). */
import { type ComponentRef, useCallback, useEffect, useRef } from "react";
import {
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
  TextInput,
} from "react-native";
import { createFocusReveal, type FocusReveal } from "./revealFocus.ts";

export const useRevealFocused = (overlap: number) => {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const reveal = useRef<FocusReveal | null>(null);

  useEffect(() => {
    const created = createFocusReveal<
      NonNullable<ReturnType<typeof TextInput.State.currentlyFocusedInput>>
    >({
      focused: () => TextInput.State.currentlyFocusedInput() ?? null,
      measure: (field, found, missing) => {
        const content = scrollRef.current?.getInnerViewRef();

        // A field outside the body (the pinned footer's) is never under the keyboard.
        if (content == null) return;
        field.measureLayout(content, (_x, top, _width, height) => found(top, height), missing);
      },
      scrollTo: (y) => scrollRef.current?.scrollTo({ y, animated: true }),
      nextFrame: (run) => {
        const frame = requestAnimationFrame(run);

        return () => cancelAnimationFrame(frame);
      },
    });

    reveal.current = created;

    return () => {
      created.dispose();
      reveal.current = null;
    };
  }, []);

  useEffect(() => {
    reveal.current?.overlapChanged(overlap);
  }, [overlap]);

  // The body's new height lands after the padding: reveal against it.
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    reveal.current?.bodyLaidOut(event.nativeEvent.layout.height);
  }, []);

  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    reveal.current?.scrolled(event.nativeEvent.contentOffset.y);
  }, []);

  // A field's focus bubbles to the body, however it came: a tap, `autoFocus` or a return key.
  const onFocus = useCallback(() => reveal.current?.fieldFocused(), []);

  return { scrollRef, onLayout, onScroll, onFocus };
};
