/**
 * How the Session context card is open (10-7, ADR 0145): closed, open by hover (focus stays
 * where it was) or open by a click or ↵ (focus moves into the card). Every close goes back
 * to closed, so a hover after a click-open never takes focus. `opens` counts the opens: the
 * card's spend is asked for once per open, never for a pointer that passes by.
 */
import { createMachineStore } from "@polaris/view-state";
import { useEffect, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

const opened =
  (target: "hover" | "focused") =>
  ({ context }: { readonly context: { readonly opens: number } }) => ({
    target,
    context: { opens: context.opens + 1 },
  });

export const contextOpenMachine = createMachine({
  id: "contextOpen",
  schemas: {
    context: types<{ readonly opens: number }>(),
    events: {
      hovered: types<Record<never, never>>(),
      clicked: types<Record<never, never>>(),
      closed: types<Record<never, never>>(),
    },
  },
  context: { opens: 0 },
  initial: "closed",
  states: {
    closed: { on: { hovered: opened("hover"), clicked: opened("focused") } },
    hover: { on: { clicked: { target: "focused" }, closed: { target: "closed" } } },
    focused: { on: { closed: { target: "closed" } } },
  },
});

export const contextOpens = createMachineStore(contextOpenMachine);

/** One readout's card per session; its snapshot outlives renders and is dropped when the key goes. */
export const useContextOpen = (key: string) => {
  const snapshot = useSyncExternalStore(contextOpens.subscribe, () => contextOpens.get(key));

  useEffect(() => () => contextOpens.forget(key), [key]);

  return {
    open: !snapshot.matches("closed"),
    focusIn: snapshot.matches("focused"),
    opens: snapshot.context.opens,
    hovered: () => contextOpens.send(key, { type: "hovered" }),
    clicked: () => contextOpens.send(key, { type: "clicked" }),
    closed: () => contextOpens.send(key, { type: "closed" }),
  };
};
