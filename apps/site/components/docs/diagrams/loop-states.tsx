"use client";

import { type GraphState, type GraphTransition, StateGraph } from "./state-graph";

// Loop states, from the Loop machine (apps/daemon/src/engine/loop.ts) and the rail's words for them.
const loopStates: readonly GraphState[] = [
  {
    id: "running",
    label: "Running",
    glyph: "dither",
    detail:
      "The loop runs its rounds. When every task in a round is accepted, the daemon reads the exit condition. If it does not hold and the cap allows, the next round starts at once.",
  },
  {
    id: "exited",
    label: "Done",
    glyph: "check",
    detail:
      "The exit condition held after a round. The chip shows a check mark, the loop reads done, and the rounds left are not needed. Tasks and gates that wait on the loop can go on.",
  },
  {
    id: "capped",
    label: "Cap reached",
    glyph: "blocked",
    detail:
      "The last round the cap allows ran and the condition still did not hold. The loop stops and waits on the lead. It shows Raise cap and End loop. This is a wait, not a failure, and it does not need you unless the lead hands it up.",
  },
  {
    id: "unchecked",
    label: "Check not run",
    glyph: "blocked",
    detail:
      "The daemon could not read the exit condition, so it had nothing to judge. The reason shows on the reading line, for example that the command did not finish within 10 minutes. The loop shows Check again and End loop.",
  },
  {
    id: "handed-up",
    label: "Needs You",
    glyph: "hand",
    attention: true,
    detail:
      "The lead handed a stopped loop to you, with its reason. It is still capped or unchecked, and the same buttons decide it: Raise cap or Check again to continue, or End loop.",
  },
  {
    id: "ended",
    label: "Ended",
    glyph: "hollow",
    detail:
      "The lead or you ended the loop. Running attempts finish, but no new round starts. The loop then reads as a plain parent, and its earlier rounds stay readable.",
  },
];

const loopTransitions: readonly GraphTransition[] = [
  { from: "running", to: "exited", when: "when a reading meets the exit condition" },
  { from: "running", to: "capped", when: "when the cap's last round misses it" },
  { from: "running", to: "unchecked", when: "if the check could not run" },
  { from: "running", to: "ended", when: "when the lead or you end it" },
  { from: "capped", to: "running", when: "when the cap is raised: the next round starts" },
  { from: "capped", to: "handed-up", when: "when the lead hands it up" },
  { from: "capped", to: "ended", when: "when the lead or you end it" },
  { from: "unchecked", to: "running", when: "on Check again: the same round is read again" },
  { from: "unchecked", to: "handed-up", when: "when the lead hands it up" },
  { from: "unchecked", to: "ended", when: "when the lead or you end it" },
  { from: "handed-up", to: "running", when: "when you raise the cap or check again" },
  { from: "handed-up", to: "ended", when: "when you end it" },
];

export function LoopStates() {
  return (
    <StateGraph
      label="Loop states"
      hint="Choose a state to see where it goes"
      states={loopStates}
      transitions={loopTransitions}
      initial="capped"
    />
  );
}
