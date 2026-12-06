/** Each session's Output front-tab machine snapshot, keyed by the session's `uiKey`. */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { initialTransition, transition } from "xstate";
import { type AgentTool, type FrontEvent, frontMachine, type FrontSnapshot } from "./machine.ts";

const INITIAL: FrontSnapshot = initialTransition(frontMachine)[0];

const store = createStore<Readonly<Record<string, FrontSnapshot>>>(() => ({}));

export const frontSnapshot = (key: string): FrontSnapshot => store.getState()[key] ?? INITIAL;

export const useFrontSnapshot = (key: string): FrontSnapshot =>
  useStore(store, (s) => s[key] ?? INITIAL);

/** What the machine asked for besides its new state. */
export interface FrontEffects {
  readonly dot: AgentTool | null;
  readonly offer: boolean;
}

type Emitted = { readonly type: "dot"; readonly tool: AgentTool } | { readonly type: "offer" };

const isEmitted = (event: { readonly type: string }): event is Emitted =>
  event.type === "dot" || event.type === "offer";

/** Sends `event` to the session's machine and keeps its next snapshot. */
export const sendFront = (key: string, event: FrontEvent): FrontEffects => {
  const before = frontSnapshot(key);
  const [next, actions] = transition(frontMachine, before, event);
  let dot: AgentTool | null = null;
  let offer = false;

  for (const action of actions) {
    if (action.kind !== "emit" || !isEmitted(action.event)) continue;
    const emitted = action.event;

    if (emitted.type === "dot") dot = emitted.tool;
    else offer = true;
  }

  if (next !== before) store.setState({ [key]: next });

  return { dot, offer };
};
