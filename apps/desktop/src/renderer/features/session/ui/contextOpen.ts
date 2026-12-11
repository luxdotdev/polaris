/**
 * How the Session context card is open (10-7, ADR 0145): closed, open by hover (focus stays
 * where it was) or open by a click or ↵ (focus moves into the card). Every close goes back
 * to closed, so a hover after a click-open never takes focus.
 */
import { createMachineStore } from "@polaris/view-state";
import { useEffect, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

export const contextOpenMachine = createMachine({
  id: "contextOpen",
  schemas: {
    events: {
      hovered: types<Record<never, never>>(),
      clicked: types<Record<never, never>>(),
      closed: types<Record<never, never>>(),
    },
  },
  initial: "closed",
  states: {
    closed: { on: { hovered: { target: "hover" }, clicked: { target: "focused" } } },
    hover: { on: { clicked: { target: "focused" }, closed: { target: "closed" } } },
    focused: { on: { closed: { target: "closed" } } },
  },
});

export const contextOpens = createMachineStore(contextOpenMachine);

/** One readout's card; its snapshot outlives renders and is dropped when the readout goes. */
export const useContextOpen = (key: string) => {
  const snapshot = useSyncExternalStore(contextOpens.subscribe, () => contextOpens.get(key));

  useEffect(() => () => contextOpens.forget(key), [key]);

  return {
    open: !snapshot.matches("closed"),
    focusIn: snapshot.matches("focused"),
    hovered: () => contextOpens.send(key, { type: "hovered" }),
    clicked: () => contextOpens.send(key, { type: "clicked" }),
    closed: () => contextOpens.send(key, { type: "closed" }),
  };
};
