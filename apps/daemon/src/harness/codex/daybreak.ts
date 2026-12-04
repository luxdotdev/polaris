/**
 * Daybreak Blue on Codex (ENG-1084): the program a Turn requests, the session's opt-in and
 * access check (access itself is read in `models.ts`), and the copy for `cyberPolicy`.
 * `daybreakRed` is never requested: the only program this module produces is `daybreakBlue`.
 */
import { type ModelAccessDenied, modelAccessDenied } from "@polaris/protocol";
import type { CyberAccessProgram } from "./generated/v2/CyberAccessProgram.ts";
import { Effect } from "effect";
import { readableError } from "./mapping.ts";
import type * as P from "./protocol.ts";
import { codexError, type RpcConnection } from "./RpcConnection.ts";
import { DAYBREAK_BLUE, gateOf } from "../modelAccess.ts";
import { requireDaybreak } from "./models.ts";

/** The program a Turn on `model` requests; null leaves Codex's automatic choice. */
export const cyberProgramFor = (model: string | null): CyberAccessProgram | null =>
  model === DAYBREAK_BLUE ? "daybreakBlue" : null;

type CodexTurnError = { readonly message: string; readonly codexErrorInfo?: unknown };

/** Why a Turn failed, as `TurnEnded` carries it. */
export interface TurnFailure {
  readonly message: string;
  readonly denied?: ModelAccessDenied;
}

/** Why a Turn failed: Codex's `cyberPolicy` on Daybreak Blue is a typed `ModelAccessDenied`. */
export const turnFailure = (error: CodexTurnError, model: string | null): TurnFailure => {
  const said = readableError(error.message);

  if (error.codexErrorInfo !== "cyberPolicy") return { message: said };

  if (model !== DAYBREAK_BLUE)
    return { message: `OpenAI's cybersecurity policy stopped this Turn. Codex said: ${said}` };
  const denied = modelAccessDenied("codex", model, "daybreak");

  return { message: denied.message, denied };
};

/** `turn/start` with codex 0.172's experimental `cyberAccessProgram`. */
export type DaybreakTurnStart = P.ClientParams["turn/start"] & {
  cyberAccessProgram?: CyberAccessProgram;
};

const needsOwnSession = () =>
  codexError(
    "Daybreak Blue needs its own agent session. Start a new session on Daybreak Blue; this one keeps its Model."
  );

/**
 * A session's Daybreak: `cyberAccessProgram` is experimental in app-server, so only a session
 * opened on Daybreak Blue opts its connection in, checks access at open, and sends the program.
 */
export const daybreakSession = (model: string | null) => {
  const optedIn = gateOf(model) === "daybreak";

  return {
    optedIn,
    /** Refuses the session when the account's catalog says Daybreak isn't granted. */
    check: (conn: RpcConnection) =>
      optedIn && model !== null ? requireDaybreak(conn, model) : Effect.void,
    /** The program a Turn on `turnModel` sends; a switch to Daybreak Blue here is refused. */
    programFor: (turnModel: string | null) => {
      const program = cyberProgramFor(turnModel);

      return program !== null && !optedIn
        ? Effect.fail(needsOwnSession())
        : Effect.succeed(program);
    },
  };
};
