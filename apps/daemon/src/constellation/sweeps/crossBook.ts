/**
 * Whether an Agent Session may read another checkout's book (ADR 0146), and which Sweeps such a
 * read leaves out. Stub: ENG-1416's agent tools fill it in.
 */
import type { SessionId, Sweep } from "@polaris/protocol";
import { Data } from "effect";
import type { ReadModel } from "../../store/model.ts";

export type CrossBookAccess = Data.TaggedEnum<{
  /** A paired-Sweep worker of a running Round, or a Subagent under one: its own view only. */
  Confined: Record<never, never>;
  /** `held` is true for a Sweep of a Round still running anywhere: no agent reads it across books. */
  Open: { readonly held: (sweep: Sweep) => boolean };
}>;

export const CrossBookAccess = Data.taggedEnum<CrossBookAccess>();

/** Confined until it is implemented: a stub must never open a sibling's work. */
export const crossBookAccess = (_model: ReadModel, _sessionId: SessionId): CrossBookAccess =>
  CrossBookAccess.Confined();
