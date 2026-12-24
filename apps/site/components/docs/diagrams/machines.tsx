"use client";

import { type GraphState, type GraphTransition, StateGraph } from "./state-graph";

// Session States and their transitions, from the Agent Session machine (apps/daemon/src/engine/README.md).
const sessionStates: readonly GraphState[] = [
  {
    id: "starting",
    label: "Starting",
    glyph: "dither-faint",
    detail:
      "Polaris is starting the harness or resuming it. You cannot send a turn yet. If the harness does not start in 90 seconds, the agent session fails.",
  },
  {
    id: "working",
    label: "Working",
    glyph: "dither",
    detail:
      "The agent is running a turn. Its dither moves in the harness colour. You can watch, steer it with a new message, queue a follow-up, or press Stop (⌘.).",
  },
  {
    id: "idle",
    label: "Idle",
    glyph: "dot",
    detail:
      "The last turn ended and the harness is still running. Send a prompt to start the next turn. If subagents still run in the background, the row reads “Waiting on 2 subagents” instead.",
  },
  {
    id: "dormant",
    label: "Dormant",
    glyph: "hollow",
    detail:
      "The harness is not running, but the agent session is saved. Send a prompt and Polaris resumes it. Nothing is lost.",
  },
  {
    id: "needs-you",
    label: "Needs You",
    glyph: "hand",
    attention: true,
    detail:
      "The agent waits for you: an approval, an answer to a question, or a secret. It sorts to the top of the sidebar and notifies you. Nothing else in the app uses this colour.",
  },
  {
    id: "failed",
    label: "Failed",
    glyph: "failed",
    detail:
      "The harness crashed during a turn, or a turn ended in an error. Read the error in the conversation, then press Retry or send a new prompt.",
  },
  {
    id: "limited",
    label: "Limited",
    glyph: "hourglass",
    detail:
      "The harness stopped at a usage limit of your plan. This is a wait, not a failure. Press Continue, or turn on Resume at reset to continue when the limit resets.",
  },
  {
    id: "in-terminal",
    label: "In Terminal",
    glyph: "terminal",
    detail:
      "You took the agent session over in the harness's own terminal. Polaris follows the conversation but does not send turns. Press Take back to return it to Polaris.",
  },
  {
    id: "archived",
    label: "Archived",
    glyph: "archive",
    detail:
      "You put the agent session away, or Polaris archived it after a long time dormant. It leaves the active list. Unarchive brings it back as Dormant.",
  },
];

const sessionTransitions: readonly GraphTransition[] = [
  { from: "starting", to: "working", when: "when the harness opens with a turn" },
  { from: "starting", to: "idle", when: "when it resumes with no turn" },
  { from: "starting", to: "failed", when: "if the harness does not start" },
  { from: "working", to: "needs-you", when: "when the agent asks for approval or an answer" },
  { from: "working", to: "idle", when: "when the turn ends" },
  { from: "working", to: "failed", when: "when the turn ends in an error, or the harness crashes" },
  { from: "working", to: "limited", when: "when the harness reaches a usage limit" },
  { from: "working", to: "dormant", when: "if the harness exits" },
  { from: "needs-you", to: "working", when: "when you answer" },
  { from: "needs-you", to: "idle", when: "if you stop the turn" },
  { from: "idle", to: "working", when: "when you send a prompt" },
  { from: "idle", to: "dormant", when: "after a time with no turns, or if the harness crashes" },
  { from: "idle", to: "in-terminal", when: "when you choose Open in terminal" },
  { from: "idle", to: "archived", when: "when you archive it" },
  { from: "dormant", to: "starting", when: "when you send a prompt" },
  { from: "dormant", to: "in-terminal", when: "when you choose Open in terminal" },
  { from: "dormant", to: "archived", when: "when you archive it" },
  { from: "failed", to: "starting", when: "when you press Retry or send a prompt" },
  { from: "failed", to: "archived", when: "when you archive it" },
  { from: "limited", to: "starting", when: "when you press Continue, or at the reset" },
  { from: "limited", to: "working", when: "if the harness runs again by itself" },
  { from: "in-terminal", to: "starting", when: "when you press Take back" },
  { from: "archived", to: "dormant", when: "when you unarchive it" },
];

export function SessionStates() {
  return (
    <StateGraph
      label="Agent session states"
      hint="Choose a state to see where it goes"
      states={sessionStates}
      transitions={sessionTransitions}
      initial="working"
    />
  );
}

// Attempt states, from apps/daemon/src/constellation (attempts.ts, blocked.ts).
const attemptStates: readonly GraphState[] = [
  {
    id: "working",
    label: "Working",
    glyph: "dither",
    detail:
      "A worker agent session does the task in its own worktree, on a branch made from the lead branch.",
  },
  {
    id: "blocked",
    label: "Blocked",
    glyph: "blocked",
    detail:
      "The worker waits on other tasks, or on an answer from the lead. This is not Needs You: it waits on agents, not on you. It continues when the tasks it named are accepted.",
  },
  {
    id: "review",
    label: "In review",
    glyph: "ring",
    detail:
      "The worker sent a claim: its branch, the checks it ran, and what is not done. The lead reviews it. You can also Approve it or Accept it yourself.",
  },
  {
    id: "accepted",
    label: "Accepted",
    glyph: "check",
    detail:
      "Polaris merged the exact claimed commit into the lead branch. Tasks that wait on this one can start now.",
  },
  {
    id: "rejected",
    label: "Sent back",
    glyph: "hollow",
    detail:
      "The lead or you sent the claim back with a reason. The task starts a new attempt, and the worker continues from the reason.",
  },
  {
    id: "lost",
    label: "Lost",
    glyph: "hollow",
    detail:
      "The worker stopped reporting: you stopped it, its host went offline, or it was silent for 10 minutes. Dispatch the task again to start a new attempt.",
  },
  {
    id: "failed",
    label: "Failed",
    glyph: "failed",
    detail:
      "The attempt could not continue: no capacity, a lost connection, a harness error, or a problem in the work itself. Dispatch the task again when the cause is fixed.",
  },
];

const attemptTransitions: readonly GraphTransition[] = [
  { from: "working", to: "review", when: "when the worker sends a claim" },
  { from: "working", to: "blocked", when: "when the worker waits on other tasks or on the lead" },
  { from: "working", to: "lost", when: "if the worker stops reporting" },
  { from: "working", to: "failed", when: "if the attempt cannot continue" },
  { from: "blocked", to: "working", when: "when the tasks it waits on are accepted" },
  { from: "blocked", to: "rejected", when: "if the lead sends it back" },
  { from: "review", to: "accepted", when: "when the lead or you accept the claim" },
  { from: "review", to: "rejected", when: "when the lead or you send it back" },
  { from: "review", to: "review", when: "when the worker amends the claim" },
  { from: "rejected", to: "working", when: "as a new attempt, right away" },
];

export function AttemptStates() {
  return (
    <StateGraph
      label="Attempt states"
      hint="Choose a state to see where it goes"
      states={attemptStates}
      transitions={attemptTransitions.filter((t) => t.from !== t.to)}
      initial="review"
    />
  );
}

// Connection States, from packages/client/src/connection.ts.
const connectionStates: readonly GraphState[] = [
  {
    id: "connected",
    label: "Connected",
    glyph: "dot",
    detail:
      "The Desktop App has a live link to the host's daemon. The host pill shows the round trip, for example “Connected · 47 ms”.",
  },
  {
    id: "reconnecting",
    label: "Reconnecting",
    glyph: "hollow",
    detail:
      "The link dropped and Polaris retries by itself. You see the last known state, dimmed, and for how long it has tried. Agents on the host keep working.",
  },
  {
    id: "attention",
    label: "Needs Attention",
    glyph: "plug",
    detail:
      "Polaris cannot continue without you: the host key changed, sign-in failed, the daemon is not running, or a first install waits for your approval. The host shows the reason and at most one fix.",
  },
  {
    id: "offline",
    label: "Offline",
    glyph: "hollow",
    detail:
      "Polaris stopped retrying, for example after the machine was off for a long time. It shows when it last saw the host. Press Retry now when the host is back.",
  },
];

const connectionTransitions: readonly GraphTransition[] = [
  { from: "connected", to: "reconnecting", when: "when the link drops" },
  { from: "reconnecting", to: "connected", when: "when a retry succeeds" },
  { from: "reconnecting", to: "attention", when: "if the retry needs you" },
  { from: "reconnecting", to: "offline", when: "if the retries stop" },
  { from: "attention", to: "connected", when: "after you apply the fix" },
  { from: "offline", to: "reconnecting", when: "when you press Retry now" },
];

export function ConnectionStates() {
  return (
    <StateGraph
      label="Host connection states"
      hint="Choose a state to see how to leave it"
      states={connectionStates}
      transitions={connectionTransitions}
      initial="reconnecting"
    />
  );
}
