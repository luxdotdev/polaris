/**
 * The Host's live Secret Request redaction, for writers outside the Engine (the Send Log). Each
 * secret store registers itself for its scope; every registered one applies.
 */
import { Effect } from "effect";
import type { TextRedaction } from "./redaction.ts";

const sources = new Set<() => TextRedaction | null>();

/** Adds `source` until the current scope closes. */
export const registerLiveRedaction = (source: () => TextRedaction | null) =>
  Effect.acquireRelease(
    Effect.sync(() => sources.add(source)),
    () => Effect.sync(() => sources.delete(source))
  ).pipe(Effect.asVoid);

/** The redaction of every live Secret Request value on the Host, or null when none is live. */
export const liveRedaction = (): TextRedaction | null => {
  const live = [...sources].flatMap((source) => source() ?? []);

  if (live.length <= 1) return live[0] ?? null;

  return {
    text: (text) => live.reduce((out, redaction) => redaction.text(out), text),
    forms: live.flatMap((redaction) => redaction.forms),
  };
};
