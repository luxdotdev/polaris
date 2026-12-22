/**
 * "Collapse finished work" on (ENG-1741): two finished Turns, one steered, with interim
 * messages, a failed command and a sign-off after the answer. `turn-work-live` runs its last
 * Turn until the page gets a `preview:finish` event.
 */
import { TurnItem } from "@polaris/protocol";
import type { AppState } from "../../../store/store.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import type { StoreApi } from "zustand/vanilla";
import { settingsStore } from "../../settings/store.ts";
import { model, session, turn, view } from "./fixtures.ts";

const I = TurnItem.cases;

const say = (id: string, text: string) => I.AssistantMessage.make({ id, text });

const run = (id: string, command: string, exitCode = 0) =>
  I.CommandExecution.make({
    id,
    command,
    cwd: "/Users/lucas/code/polaris",
    output: exitCode === 0 ? "ok" : "1 test failed",
    exitCode,
    status: exitCode === 0 ? "completed" : "failed",
  });

const ANSWER = [
  "The sidebar no longer flickers when a session changes tier.",
  "",
  "- **Cause:** rows were keyed by their index, so a tier change remounted every row below it.",
  "- **Fix:** rows are keyed by session, in `Sidebar.tsx`.",
  "- **Checked:** the sidebar tests pass, and scrolling stays at 120 Hz.",
].join("\n");

const FILLER = Array.from({ length: 14 }, (_, n) => [
  say(`w${n}`, `Checking the ${n + 1}. sidebar group for rows keyed by their index.`),
  run(`wc${n}`, `bun test sidebar/group${n + 1}.test.ts`),
]).flat();

const base = (id: string, live: boolean): SessionModel => {
  const s = session(id, { title: "Sidebar flicker", state: live ? "working" : "idle" });
  const started = Date.now() - 400_000;
  const at = (seconds: number) => new Date(started + seconds * 1000).toISOString();

  return model({
    session: s,
    turns: [
      view(
        turn(s.id, 1, "Why does the sidebar flicker when a session finishes?", "completed", [], {
          startedAt: at(0),
          endedAt: at(134),
        }),
        [
          say("a1", "I'll read the sidebar and its tests first."),
          run("a2", "rg -n 'key=' apps/desktop/src/renderer/shell/sidebar"),
          run("a3", "bun test sidebar", 1),
          say("a4", "The test fails as expected, so the keys are the cause. Fixing them."),
          run("a5", "bun test sidebar"),
          say("a6", ANSWER),
          I.Plan.make({
            id: "a7",
            steps: [{ text: "Fix the row keys", status: "completed", detail: null }],
            explanation: null,
          }),
          say("a8", "All steps are done."),
        ]
      ),
      view(
        turn(s.id, 2, "Check the other lists too.", live ? "working" : "completed", [], {
          startedAt: at(200),
          endedAt: live ? null : at(320),
        }),
        [
          ...FILLER,
          I.UserMessage.make({
            id: "b1",
            text: "Skip the inbox, it's going away.",
            startedAt: at(275),
          }),
          say("b2", "Skipping the inbox."),
          run("b3", "bun test lists"),
          say("b4", "The other three lists already key by session. Nothing to change."),
        ]
      ),
    ],
  });
};

export const turnWork = () => base("s-turn-work", false);

export const turnWorkLive = () => base("s-turn-work-live", true);

/** The setting on, both Turns open, and the live one finishing on `preview:finish`. */
export const startTurnWork = (scene: string, store: StoreApi<AppState>, key: string) => {
  if (!scene.startsWith("turn-work")) return;
  settingsStore.setState((s) => ({ sessions: { ...s.sessions, collapseFinishedWork: true } }));

  if (scene !== "turn-work-live") return;
  window.addEventListener("preview:finish", () => {
    const done = base("s-turn-work-live", false);

    store.setState((s) => ({ sessions: { ...s.sessions, [key]: done } }));
  });
};
