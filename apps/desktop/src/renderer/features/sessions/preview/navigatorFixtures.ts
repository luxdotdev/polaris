/**
 * C1 under a Navigator (ADR 0122): the session that started it watches its Lead. For the
 * sidebar's model tests and the `#constellations/sidebar-navigator` scenes.
 */
import { type AgentSession, SessionId } from "@polaris/protocol";
import type { HostModel, SessionEntry } from "../../../store/hostModel.ts";
import { asPlain } from "../../../store/plain.ts";
import type { ConstellationView } from "../source.ts";
import { C1, C2, C3, MODELS } from "./fixtures.ts";

export const NAVIGATOR = SessionId.make("navigator");

/** The Navigator's session, Working by default or waiting on the user's decision. */
const navigatorEntry = (state: AgentSession["state"]): SessionEntry => {
  const glossary = MODELS.local.sessions.get("glossary");

  if (glossary === undefined) throw new Error("glossary is in the fixtures");
  const now = new Date().toISOString();

  return {
    ...glossary,
    session: {
      ...asPlain(glossary.session),
      id: NAVIGATOR,
      title: "Ship Constellations v1",
      state,
      createdAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
      updatedAt: now,
    },
  };
};

export const withNavigator = (state: AgentSession["state"] = "working") => {
  const view: ConstellationView = {
    ...C1,
    constellation: { ...C1.constellation, navigatorSessionId: NAVIGATOR },
  };

  const navigator = navigatorEntry(state);

  const local: HostModel = {
    ...MODELS.local,
    sessions: new Map([[NAVIGATOR, navigator], ...MODELS.local.sessions]),
  };

  return {
    view,
    navigator,
    models: { ...MODELS, local },
    views: { local: [view, C2, C3] },
  };
};
