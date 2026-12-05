/** An Idle session whose last Turn fanned out to four Subagents: the fan-out suggestion (ENG-1138). */
import { TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { agentCall, model, read, session, subagentOf, turn, view } from "./fixtures.ts";

const I = TurnItem.cases;

const PIECES = [
  ["toolu_store", "Move the store to SQLite", "Port the session store's folds onto SQLite."],
  ["toolu_feed", "Rewrite the Host feed", "Rewrite the Host feed over the new store."],
  ["toolu_mobile", "Update the Mobile App", "Point the Mobile App's cache at the new feed."],
  ["toolu_bench", "Rebaseline the bench", "Run the history bench and save new baselines."],
] as const;

export const fanOut = (): SessionModel => {
  const s = session("s-fanout", { title: "Move the store to SQLite", state: "idle" });
  const t = turn(s.id, 3, "Move the session store to SQLite, feed and apps included.", "completed");

  const subagents = PIECES.map(([id, title]) =>
    subagentOf(s.id, t.id, id, title, "completed", [
      read(`${id}-r`, "apps/daemon/src/store/index.ts"),
      I.AssistantMessage.make({ id: `${id}-m`, text: `Done: ${title.toLowerCase()}.` }),
    ])
  );

  return model({
    session: s,
    turns: [
      view(
        t,
        [
          I.AssistantMessage.make({
            id: "m1",
            text: "This splits into four pieces; I'll hand each to a subagent.",
          }),
          ...PIECES.map(([id, title, prompt]) => agentCall(id, title, prompt, true)),
          I.AssistantMessage.make({
            id: "m2",
            text: "All four came back. The store and feed changes touch the same files, so review them together.",
          }),
        ],
        [],
        subagents
      ),
    ],
  });
};
