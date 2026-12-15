/** A Daybreak refusal never substitutes a different Model or program (ADR 0147). */
import { Effect, Result } from "effect";
import { requireDaybreak } from "./models.ts";
import type { HarnessCall } from "./slash.ts";
import type { Chosen } from "./turnStart.ts";
import { type RpcConnection, codexError } from "./RpcConnection.ts";
import {
  normalizeDaybreak,
  DAYBREAK_UNAVAILABLE_ON_MODEL,
  type ModelAccessDenied,
  modelAccessDenied,
} from "@polaris/protocol";
import type { CyberAccessProgram } from "./generated/v2/CyberAccessProgram.ts";
import { readableError } from "./mapping.ts";
import * as P from "./protocol.ts";

/** Also covers an old log or a direct driver caller, outside the command decider. */
export const codexPick = (model: string | null, daybreak?: boolean) => {
  const pick = normalizeDaybreak({ model, daybreak });

  return Result.isFailure(pick)
    ? Effect.fail(codexError(pick.failure.message))
    : Effect.succeed(pick.success);
};

type CodexTurnError = { readonly message: string; readonly codexErrorInfo?: unknown };

/** Why a Turn failed, as `TurnEnded` carries it. */
export interface TurnFailure {
  readonly message: string;
  readonly recheckDaybreak?: boolean;
  readonly denied?: ModelAccessDenied;
}

/** Why a Turn failed: Codex's `cyberPolicy` on Daybreak Blue is a typed `ModelAccessDenied`. */
export const turnFailure = (
  error: CodexTurnError,
  model: string | null,
  daybreak: boolean
): TurnFailure => {
  if (
    daybreak &&
    P.isForbidden(error.codexErrorInfo) &&
    error.message.includes("Daybreak isn't available for this model")
  )
    return { message: DAYBREAK_UNAVAILABLE_ON_MODEL, recheckDaybreak: true };
  const said = readableError(error.message);

  if (error.codexErrorInfo !== "cyberPolicy") return { message: said };

  if (!daybreak || model === null)
    return { message: `OpenAI's cybersecurity policy stopped this Turn. Codex said: ${said}` };
  const denied = modelAccessDenied("codex", model, "daybreak");

  return { message: denied.message, denied };
};

/** `turn/start` with codex 0.172's experimental `cyberAccessProgram`. */
export type DaybreakTurnStart = P.ClientParams["turn/start"] & {
  cyberAccessProgram?: Extract<CyberAccessProgram, "daybreakBlue" | "standard">;
};

export const chosenFor = (input: Chosen, daybreak: boolean): Chosen => ({
  model: input.model,
  effort: input.effort,
  serviceTier: input.serviceTier ?? null,
  daybreak: input.daybreak ?? daybreak,
});

export const turnPick = Effect.fnUntraced(function* (
  conn: RpcConnection,
  requested: Chosen,
  previous: Chosen | null,
  current: string | null,
  call: HarnessCall | null
) {
  const pick = yield* codexPick(requested.model, requested.daybreak);
  const model = pick.model ?? current;

  if (pick.daybreak && call?.method === "review/start")
    return yield* codexError(
      "Codex's /review can't run with Daybreak. Start the review in a session without Daybreak."
    );

  if (pick.daybreak && (!previous?.daybreak || previous.model !== model))
    yield* requireDaybreak(conn, model);

  return { ...requested, ...pick };
});

export const checkOpen = (conn: RpcConnection, options: Chosen) =>
  options.daybreak ? requireDaybreak(conn, options.model) : Effect.void;
