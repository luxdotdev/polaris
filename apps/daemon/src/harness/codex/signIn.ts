/** Codex's word that a Turn failed because its sign-in was refused (an HTTP 401). */
import { Option, Schema } from "effect";

const WithStatus = Schema.Record(
  Schema.String,
  Schema.Struct({ httpStatusCode: Schema.optional(Schema.NullOr(Schema.Number)) })
);

const decodeWithStatus = Schema.decodeUnknownOption(WithStatus);

/** A failed Turn's `error`, as `turn/completed` carries it. */
export interface CodexTurnError {
  readonly codexErrorInfo?: unknown;
}

/** True for `"unauthorized"` or any `codexErrorInfo` variant that carries a 401. */
export const isSignInRefused = (error: CodexTurnError | null): boolean => {
  if (error === null) return false;

  if (error.codexErrorInfo === "unauthorized") return true;

  return Option.exists(decodeWithStatus(error.codexErrorInfo), (variants) =>
    Object.values(variants).some((variant) => variant.httpStatusCode === 401)
  );
};
