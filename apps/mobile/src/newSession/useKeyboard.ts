/** The software keyboard's height while it is up, and how long it takes to move. */
import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";

export interface KeyboardFrame {
  readonly height: number;
  readonly duration: number;
}

const HIDDEN: KeyboardFrame = { height: 0, duration: 250 };

/** A keyboard already up sends no show event: start from where it is. */
const current = (): KeyboardFrame => {
  const up = Keyboard.metrics();

  return up == null ? HIDDEN : { height: up.height, duration: 0 };
};

/** Follows the keyboard throughout, so `active` turning on reads where it is now. */
export const useKeyboard = (active: boolean): KeyboardFrame => {
  const [frame, setFrame] = useState<KeyboardFrame>(current);

  useEffect(() => {
    const ios = Platform.OS === "ios";

    const shown = Keyboard.addListener(ios ? "keyboardWillShow" : "keyboardDidShow", (event) =>
      setFrame({ height: event.endCoordinates.height, duration: event.duration || 250 })
    );

    const hidden = Keyboard.addListener(ios ? "keyboardWillHide" : "keyboardDidHide", (event) =>
      setFrame({ height: 0, duration: event.duration || 250 })
    );

    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  return active ? frame : HIDDEN;
};
