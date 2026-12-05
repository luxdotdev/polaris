/**
 * Stop on its way (`#preview/stopping`), and a Codex Turn whose Stop ran out of grace
 * (`#preview/didnt-stop`): the Working strip's Stopping… and Force stop (ENG-1132).
 */
import { TurnItem } from "@polaris/protocol";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { ago, model, session, turn, view } from "./fixtures.ts";

const I = TurnItem.cases;

const stopped = (id: string, harness: "claude" | "codex", unconfirmed: boolean): SessionModel => {
  const s = session(id, { title: "Move the store to SQLite", harness, turnCount: 4 });

  const t = turn(s.id, 3, "Move the session store to SQLite.", "working", [], {
    startedAt: ago(72),
  });

  const reply = I.AssistantMessage.make({
    id: "m1",
    text: "Porting the session store's folds onto SQLite, one table at a time.",
  });

  return model({
    session: s,
    turns: [
      {
        ...view(t, [reply]),
        interrupt: { requestedAt: ago(8), unconfirmedAt: unconfirmed ? ago(3) : null },
      },
    ],
  });
};

export const stopping = () => stopped("s-stopping", "claude", false);

export const didntStop = () => stopped("s-didnt-stop", "codex", true);
