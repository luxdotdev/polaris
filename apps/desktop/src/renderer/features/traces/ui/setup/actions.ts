/**
 * Setup's side effects: install the polaris-tracing skill bundled with the Host's Daemon, then start
 * an agent session in the same checkout; or hand the fixed-exporter change to an agent.
 */
import type { AgentSession, SessionId, SessionPlacement } from "@polaris/protocol";
import { Match } from "effect";
import { Commands, newSessionId } from "../../../../commands.ts";
import { polaris } from "../../../bridge.ts";
import { send } from "../../../session/dispatch.ts";
import { withDaybreak } from "../../../harness/model/daybreak.ts";
import { askRoute, SETUP_PROMPT } from "../../model/agentSetup.ts";
import type { SetUpSteps } from "./agentActions.ts";

export interface SetupPlace {
  readonly hostKey: string;
  readonly workspaceId: string;
  /** The agent session Traces shows; a new one copies its Harness, Model and checkout. */
  readonly session: AgentSession;
  /** Where a new session works: the shown session's checkout (agentSetup.ts placementOf). */
  readonly placement: SessionPlacement;
}

/** A new agent session beside the shown one with `prompt`; its id, or null after a refusal (toasted). */
export const startAgent = async (place: SetupPlace, prompt: string): Promise<SessionId | null> => {
  const sessionId = newSessionId();
  const { session } = place;

  const started = await send(
    place.hostKey,
    // The copy runs as the shown session does, Daybreak included (ADR 0147).
    Commands.StartSession(
      withDaybreak(
        {
          sessionId,
          workspaceId: session.workspaceId,
          harness: session.harness,
          placement: place.placement,
          permissionMode: session.permissionMode,
          model: session.model,
          effort: session.effort,
          prompt,
          attachments: [],
        },
        session.daybreak
      )
    ),
    "Couldn't start the agent session"
  );

  return started ? sessionId : null;
};

/** Set up tracing's steps: install the Daemon's bundled skill for the session's Harness, then start. */
export const setUpSteps = (place: SetupPlace): SetUpSteps => ({
  install: async () => {
    const installed = await polaris().request("traces.installSkill", {
      hostKey: place.hostKey,
      harness: place.session.harness,
    });

    return installed.ok
      ? { ok: true }
      : { ok: false, message: installed.error.message, fix: installed.error.fix ?? null };
  },
  start: () => startAgent(place, SETUP_PROMPT),
});

export type Asked =
  | { readonly kind: "steered" | "sent" | "started"; readonly sessionId: SessionId }
  | { readonly kind: "refused" | "waiting" };

/**
 * Steers the shown session while it works, sends it as its next Turn when idle, sends nothing while
 * it starts, else starts one.
 */
export const askAgent = async (place: SetupPlace, prompt: string): Promise<Asked> => {
  const { session } = place;
  const title = "Couldn't hand the change to the agent";

  return Match.value(askRoute(session.state)).pipe(
    Match.when("steer", async (): Promise<Asked> =>
      (await send(place.hostKey, Commands.Steer({ sessionId: session.id, text: prompt }), title))
        ? { kind: "steered", sessionId: session.id }
        : { kind: "refused" }
    ),
    Match.when("send", async (): Promise<Asked> =>
      (await send(
        place.hostKey,
        Commands.SendTurn({ sessionId: session.id, prompt, attachments: [] }),
        title
      ))
        ? { kind: "sent", sessionId: session.id }
        : { kind: "refused" }
    ),
    Match.when("wait", async (): Promise<Asked> => ({ kind: "waiting" })),
    Match.when("start", async (): Promise<Asked> => {
      const sessionId = await startAgent(place, prompt);

      return sessionId === null ? { kind: "refused" } : { kind: "started", sessionId };
    }),
    Match.exhaustive
  );
};
