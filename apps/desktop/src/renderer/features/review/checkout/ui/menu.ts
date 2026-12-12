/**
 * The checkout menu's one open state (08-6, ADR 0145): closed, open, or asking before a
 * discard. Asking names the blocker it asks about, so a later blocker never opens at the
 * question. One snapshot per pull request, outside the chip.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

interface MenuContext {
  /** The blocker the question is about (`askKey`); null unless asking. */
  readonly asked: string | null;
}

const CLEAR: MenuContext = { asked: null };

const ask = ({ event }: { readonly event: { readonly about: string } }) => ({
  target: "asking" as const,
  context: { asked: event.about },
});

const close = () => ({ target: "closed" as const, context: CLEAR });

export const chipMenuMachine = createMachine({
  id: "checkoutMenu",
  schemas: {
    context: types<MenuContext>(),
    events: {
      /** The chip's label, or an action that only opens the menu. */
      open: types<Record<string, never>>(),
      /** A fix that throws work away asks first. */
      ask: types<{ readonly about: string }>(),
      keep: types<Record<string, never>>(),
      /** Dismissed, or an action in it ran. */
      close: types<Record<string, never>>(),
    },
  },
  context: CLEAR,
  initial: "closed",
  states: {
    closed: { on: { open: { target: "open" }, ask } },
    open: { on: { ask, close } },
    asking: {
      on: { ask, close, keep: () => ({ target: "open" as const, context: CLEAR }) },
    },
  },
});

/** What a confirmation is about: the checkout, as the Host last folded it, and its question. */
export const askKey = (checkoutId: string, updatedAt: string, confirm: string) =>
  `${checkoutId}@${updatedAt}:${confirm}`;

const menus = createMachineStore(chipMenuMachine);

export const sendMenu = (pull: string, event: Parameters<typeof menus.send>[1]) =>
  menus.send(pull, event);

export const useChipMenu = (pull: string) =>
  useSyncExternalStore(menus.subscribe, () => menus.get(pull));

/** Test teardown. */
export const clearChipMenus = () => menus.clear();
