/**
 * The Host's live Secret Request redaction, for writers outside the Engine (the Send Log). Each
 * secret store registers itself for its scope; every registered one applies.
 */
import type { TurnItem } from "@polaris/protocol";
import { Cause, Effect, Logger, Predicate } from "effect";
import { heldTail, REDACTED, type TextRedaction } from "./redaction.ts";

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
    literals: live.flatMap((redaction) => redaction.literals),
    readByteTails: live[0]!.readByteTails,
  };
};

/** `text` without any live Secret Request value. */
export const withoutLiveSecrets = (text: string): string => liveRedaction()?.text(text) ?? text;

/** Output still growing, redacted and without a tail that may begin a live secret. */
export const shownSoFar = (text: string): string => {
  const live = liveRedaction();

  if (live === null) return text;
  const redacted = live.text(text);

  return redacted.slice(0, redacted.length - heldTail(redacted, live));
};

/** A running item, already redacted, without a tail of its text that may begin a live secret. */
export const heldItem = (item: TurnItem): TurnItem => {
  const live = liveRedaction();

  if (live === null) return item;
  // SAFETY: this literal resolves to the bundled module typed below.
  // oxlint-disable-next-line typescript/no-require-imports -- Publishing is synchronous; a Daemon that never has a secret doesn't load it.
  const { holdItem } = require("./heldItem.ts") as typeof import("./heldItem.ts");

  return holdItem(item, live);
};

/** Output cut at a cap, redacted, with a tail that may begin a live secret replaced by the marker. */
export const cutRedacted = (text: string): string => {
  const live = liveRedaction();

  if (live === null) return text;
  const redacted = live.text(text);
  const tail = heldTail(redacted, live);

  return tail === 0 ? redacted : `${redacted.slice(0, redacted.length - tail)}${REDACTED}`;
};

const shownCause = (cause: Cause.Cause<unknown>) => withoutLiveSecrets(Cause.pretty(cause));

/** The parts of a log line as the console prints them, on one line, without any live secret. */
export const shownLogParts = (parts: ReadonlyArray<unknown>): string =>
  withoutLiveSecrets(
    parts.map((part) => (Predicate.isString(part) ? part : Bun.inspect(part))).join(" ")
  );

/** `logger`, handed messages and causes without any live secret; untouched while none is live. */
export const redactedLogger = <A>(logger: Logger.Logger<unknown, A>): Logger.Logger<unknown, A> =>
  Logger.make((options) => {
    if (liveRedaction() === null) return logger.log(options);

    const parts: Array<unknown> = Array.isArray(options.message)
      ? Array.from<unknown>(options.message)
      : [options.message];

    if (options.cause.reasons.length > 0) parts.push(Cause.pretty(options.cause));

    return logger.log({ ...options, message: shownLogParts(parts), cause: Cause.empty });
  });

/** Logs a failure whose cause may quote a Harness's words, without any live secret (ADR 0089). */
export const logRedactedError = (message: string) => (cause: Cause.Cause<unknown>) =>
  Effect.suspend(() => Effect.logError(message, shownCause(cause)));

/** {@link logRedactedError} at the warning level. */
export const logRedactedWarning = (message: string) => (cause: Cause.Cause<unknown>) =>
  Effect.suspend(() => Effect.logWarning(message, shownCause(cause)));
