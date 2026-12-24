/** `?view=working`: "Fix overdue totals" on Turn 12 with a command in flight, for the Working strip. */
import { Turn, TurnItem } from "@polaris/protocol";
import { emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, sessionKey } from "../../../store/store.ts";
import { fixtureAppState, HOST } from "./appState.ts";
import { FIXTURE_CHECKOUT, FIXTURE_SESSION, FIXTURE_TURNS } from "./fixtures.ts";

const command = TurnItem.cases.CommandExecution.make({
  id: "cmd-overdue",
  command: "bun test overdue-totals",
  cwd: FIXTURE_CHECKOUT.checkout,
  output: "",
  exitCode: null,
  status: "running",
});

export const workingState = (): AppState => {
  const state = fixtureAppState();
  const model = state.hostModels[HOST];
  const entry = model?.sessions.get(FIXTURE_SESSION);

  if (model === undefined || entry === undefined) throw new Error("The fixture session is missing");
  const session = { ...entry.session, state: "working" as const };

  const turn = new Turn({
    id: FIXTURE_TURNS[12].id,
    sessionId: FIXTURE_SESSION,
    index: 11,
    prompt: "Fix the overdue totals",
    attachments: [],
    model: null,
    effort: null,
    checkpointBefore: null,
    checkpointAfter: null,
    status: "working",
    startedAt: session.createdAt,
    endedAt: null,
  });

  return {
    ...state,
    hostModels: {
      [HOST]: { ...model, sessions: new Map([[FIXTURE_SESSION, { ...entry, session }]]) },
    },
    sessions: {
      [sessionKey(HOST, FIXTURE_SESSION)]: {
        ...emptySessionModel,
        synchronized: true,
        session,
        turns: [
          {
            turn,
            items: [],
            live: new Map([[command.id, { item: command, text: "", output: "" }]]),
            subagents: [],
          },
        ],
      },
    },
  };
};
