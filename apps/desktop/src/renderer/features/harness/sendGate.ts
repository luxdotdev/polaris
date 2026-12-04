/**
 * The access check at the send boundary (ENG-1084): every command the Desktop App sends that
 * carries a Model (a new session, a Model switch, a Fork) passes here first, whichever view sent
 * it. A Model the Harness account can't run is refused with the Daemon's words and never sent.
 */
import type { Command, HarnessKind, ModelGate } from "@polaris/protocol";
import { Match } from "effect";
import type { StoreApi } from "zustand/vanilla";
import type { AppState } from "../../store/store.ts";
import { currentListing } from "./listings.ts";
import { gateOfId, refusal } from "./model/security.ts";

let app: StoreApi<AppState> | null = null;

/** Lets the check read the sessions a Model switch or a Fork names. */
export const connectModelGate = (store: StoreApi<AppState> | null) => {
  app = store;
};

const sessionOf = (hostKey: string, sessionId: string) =>
  app?.getState().hostModels[hostKey]?.sessions.get(sessionId)?.session;

/** The Harness that lists a gated Model, for a switch on a session this window doesn't know. */
const HARNESS_OF_GATE: Readonly<Record<ModelGate, HarnessKind>> = {
  daybreak: "codex",
  mythos: "claude",
};

interface Sent {
  readonly harness: HarnessKind | undefined;
  readonly model: string | null;
}

/** The Model a command makes a session run, a Fork's inherited one included. */
const sentModel = (hostKey: string, command: Command): Sent | null =>
  Match.value(command).pipe(
    Match.tag("StartSession", (c): Sent => ({ harness: c.harness, model: c.model })),
    Match.tag("SetModel", (c): Sent => ({
      harness: sessionOf(hostKey, c.sessionId)?.harness,
      model: c.model,
    })),
    Match.tag("ForkSession", (c): Sent => {
      const parent = sessionOf(hostKey, c.fromSessionId);
      // A null Model keeps the parent's when the Harness stays the same.
      const inherited = parent?.harness === c.harness ? parent.model : null;

      return { harness: c.harness, model: c.model ?? inherited };
    }),
    Match.orElse(() => null)
  );

/**
 * Why `command` can't be sent: the account can't run the Model it carries. Null, at once, for a
 * command with no gated Model, so every other command still leaves without waiting.
 */
export const modelRefusal = (hostKey: string, command: Command): Promise<string | null> | null => {
  const sent = sentModel(hostKey, command);
  const gate = sent === null ? null : gateOfId(sent.model);

  if (sent === null || gate === null) return null;

  return currentListing(hostKey, sent.harness ?? HARNESS_OF_GATE[gate]).then((listing) =>
    refusal(listing, sent.model)
  );
};
