/**
 * A Lead's own dismissal (ADR 0146, ENG-1623): who the Daemon binds to a Lead seat, and which
 * records that Lead may dismiss. Stubs: ENG-1623 fills them in.
 */
import type { LeadActor, SessionId, Vulnerability, VulnerabilityRefused } from "@polaris/protocol";
import { Effect } from "effect";
import type { ReadModel } from "../store/model.ts";
import type { VulnerabilityBook } from "../store/vulnerabilities.ts";
import { notYetAvailable } from "./refusals.ts";

type Refused<A> = Effect.Effect<A, VulnerabilityRefused>;

const unavailable = () => notYetAvailable("A Lead dismissing a Vulnerability");

/**
 * The Lead seat `sessionId` holds now, from the Constellations in `model` alone: `E-LEAD-ONLY`
 * for any other session. Call it inside the commit's decide, never from a tool's input.
 */
export const leadOf = (_model: ReadModel, _sessionId: SessionId): Refused<LeadActor> =>
  Effect.fail(unavailable());

/** `E-LEAD-SCOPE`, `E-USER-REOPENED` or `E-NOT-OPEN` unless `lead` may dismiss `vulnerability`. */
export const leadMayDismiss = (
  _model: ReadModel,
  _book: VulnerabilityBook,
  _lead: LeadActor,
  _vulnerability: Vulnerability
): Refused<void> => Effect.fail(unavailable());
