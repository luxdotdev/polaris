/** How far the software keyboard covers one sheet, followed as the keyboard and the sheet move. */
import { type ComponentRef, useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, type KeyboardEvent, LayoutAnimation, Platform, View } from "react-native";
import { keyboardOverlap } from "./keyboard.ts";

/** A keyboard already up sends no show event: start from where it is. */
const topNow = (): number | null => Keyboard.metrics()?.screenY ?? null;

export const useKeyboardOverlap = () => {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const keyboardTop = useRef(topNow());
  const shown = useRef(0);
  const [overlap, setOverlap] = useState(0);

  // Measured in the window: a form sheet's own frame says nothing of where the keyboard is.
  const measure = useCallback((duration: number) => {
    ref.current?.measureInWindow((_x, y, _width, height) => {
      const next = keyboardOverlap(y + height, keyboardTop.current);

      if (next === shown.current) return;
      shown.current = next;

      if (duration > 0)
        LayoutAnimation.configureNext({
          duration,
          update: { duration, type: LayoutAnimation.Types.keyboard },
        });
      setOverlap(next);
    });
  }, []);

  useEffect(() => {
    const ios = Platform.OS === "ios";

    const moved = (event: KeyboardEvent) => {
      keyboardTop.current = event.endCoordinates.screenY;
      measure(event.duration);
    };

    const hidden = (event: KeyboardEvent) => {
      keyboardTop.current = null;
      measure(event.duration);
    };

    // After the keyboard lands the sheet may have moved with it: measure again where it rests.
    const settled = (event: KeyboardEvent) => {
      keyboardTop.current = event.endCoordinates.screenY;
      measure(0);
    };

    const subscriptions = ios
      ? [
          Keyboard.addListener("keyboardWillChangeFrame", moved),
          Keyboard.addListener("keyboardDidShow", settled),
          Keyboard.addListener("keyboardWillHide", hidden),
        ]
      : [
          Keyboard.addListener("keyboardDidShow", moved),
          Keyboard.addListener("keyboardDidHide", hidden),
        ];

    return () => subscriptions.forEach((subscription) => subscription.remove());
  }, [measure]);

  const onLayout = useCallback(() => measure(0), [measure]);

  return { probeRef: ref, onLayout, overlap };
};
