/** Output's front tab per Agent Session: the machine, its store, and the ways to move it. */
export { onAgentOpened, pickTab } from "./actions.ts";

export {
  type FrontAvailable,
  type FrontTab,
  frontMachine,
  type KeptSubagent,
  shownTab,
  type ShownTab,
} from "./machine.ts";

export { frontSnapshot, sendFront, useFrontSnapshot } from "./store.ts";

export { useShownTab } from "./hooks.ts";
