/**
 * An Idle session whose latest Turn left a long Suggested Reply (`#preview/suggested-reply`): the
 * whole reply, two lines of its own, with the `⇥ Tab` keycap after it (ENG-1223).
 */
import { SessionId, SuggestedReply, TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { ago, model, session, turn, view } from "./fixtures.ts";

const I = TurnItem.cases;

const REPLY =
  "Can you finish the 0.13.1 release run, publish the draft release, and move ENG-1221 and " +
  "ENG-1222 to Done once it's out?\nThen open a follow-up for the notarization warning.";

export const suggestedReply = (): SessionModel => {
  const id = SessionId.make("s-suggested-reply");

  const t = turn(id, 2, "Tag 0.13.1 and start the release run.", "completed", [], {
    startedAt: ago(14),
    endedAt: ago(2),
  });

  const s = session("s-suggested-reply", {
    title: "Cut the 0.13.1 release",
    turnCount: 3,
    state: "idle",
    suggestedReply: new SuggestedReply({ turnId: t.id, text: REPLY, source: "harness" }),
  });

  const answer = I.AssistantMessage.make({
    id: "m1",
    text: "Tagged v0.13.1 and started the release run; the draft release is waiting for its assets.",
  });

  return model({ session: s, turns: [view(t, [answer])] });
};
