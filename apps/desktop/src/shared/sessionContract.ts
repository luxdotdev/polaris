/**
 * An open session's requests that aren't Commands: the Harness TUI's launch, older Turns, and
 * its Aside (ADR 0125; capability `session.asides`), and the favicons of the sites it read.
 * The renderer imports this for types only.
 */
import { AsideEntryId, SessionId, type TerminalLaunch, type TurnPage } from "@polaris/protocol";
import { Schema } from "effect";
import { FaviconRequestInputs, type FaviconRequestOutputs } from "./faviconContract.ts";

const HostKey = Schema.String.check(Schema.isMinLength(1));

export const SessionRequestInputs = {
  ...FaviconRequestInputs,
  /** Asks in the session's open Aside; refused with code `AsideRefused` and its reason. */
  "aside.ask": Schema.Struct({
    hostKey: HostKey,
    sessionId: SessionId,
    question: Schema.NonEmptyString,
  }),
  "aside.stop": Schema.Struct({ hostKey: HostKey, sessionId: SessionId, entryId: AsideEntryId }),
  "aside.clear": Schema.Struct({ hostKey: HostKey, sessionId: SessionId }),
} as const;

export interface SessionRequestOutputs extends FaviconRequestOutputs {
  readonly "session.terminalCommand": TerminalLaunch | null;
  readonly "session.turns": TurnPage;
  readonly "aside.ask": { readonly asideId: string; readonly entryId: string };
  readonly "aside.stop": null;
  readonly "aside.clear": null;
}
