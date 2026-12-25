/** One database or driver error as a Data error, for the user or, without row values, for an agent. */
import { DataError, scrubCredentials } from "@polaris/protocol";
import { Match, Predicate, Redacted, Schema } from "effect";
import {
  agentText,
  serverFailure,
  type AgentStatement,
  type AgentText,
  type ServerFailure,
} from "./agentError.ts";

interface Location {
  readonly sql: string;
  readonly prefix: string;
}

const WITHHELD =
  "The database's own message may quote a row's value, so it isn't shown to agents; the user can run this in Data (⌘4) to read it.";

const kindOf = (code: string, state: string) => {
  if (["25006", "1792"].includes(state)) return "read-only";

  if (["57014", "3024", "1317"].includes(state)) return "timeout";

  return /CONNECT|AUTH|PASSWORD|CLOSED|ECONN|ENOTFOUND|TIMEOUT/.test(code) ||
    ["28P01", "28000", "1045"].includes(state)
    ? "unreachable"
    : "statement";
};

/** The user's own message, without the wrapper Polaris ran the statement in. */
const userText = (message: string, location: Location | undefined, line: number | undefined) =>
  location === undefined
    ? message
    : message
        .replace(/\n\) AS polaris_capped LIMIT \d+/g, "")
        .replace(/ at line \d+$/, line ? ` at line ${line}` : "");

/** The statement's line MySQL ends its message with; an agent's only when it is one of its lines. */
function mysqlLine(message: string, location: Location | undefined, agent: boolean) {
  const line = message.match(/ at line (\d+)$/)?.[1];

  if (location === undefined || line === undefined) return undefined;
  const own = Math.max(1, Number(line) - location.prefix.split("\n").length + 1);

  return agent ? Math.min(own, location.sql.split("\n").length) : own;
}

const placeOf = (
  position: ServerFailure["position"],
  location: Location | undefined,
  line: number | undefined
) => {
  const at = Number(position) - (location?.prefix.length ?? 0);

  if (location && Number.isInteger(at) && at > 0 && at <= location.sql.length + 1)
    return { position: at, sqlLine: location.sql.slice(0, at - 1).split("\n").length };

  return line === undefined ? undefined : { sqlLine: line };
};

/** An agent's tools show the message alone, so the place goes in it. */
const placed = (message: string, place: ReturnType<typeof placeOf>) => {
  if (place === undefined) return message;

  return `${message} at line ${place.sqlLine}${"position" in place ? `, position ${place.position}` : ""}`;
};

export function queryError(
  cause: unknown,
  known: ReadonlyArray<Redacted.Redacted<string>>,
  {
    location,
    agent,
  }: { readonly location?: Location; readonly agent?: AgentStatement | undefined } = {}
): DataError {
  if (Predicate.isTagged(cause, "DataError")) {
    const error = Schema.decodeUnknownSync(DataError)(cause);

    return new DataError({
      ...Schema.encodeSync(DataError)(error),
      message: scrubCredentials(error.message, known),
      fix: scrubCredentials(error.fix, known),
    });
  }

  const fields = serverFailure(cause);
  const state = String(fields.errno ?? fields.sqlState ?? "");

  const told: AgentText | undefined =
    agent === undefined ? undefined : agentText(fields, state, agent, location?.sql);

  const theirs = fields.message ?? "The database query failed.";

  /** Polaris's sentence for an agent, the database's own for the user. */
  const say = (sentence: string) => scrubCredentials(told === undefined ? theirs : sentence, known);

  return Match.value(kindOf(fields.code ?? "", state)).pipe(
    Match.when(
      "read-only",
      () =>
        new DataError({
          code: "E-DATA-READ-ONLY",
          message: say("The database refused a write in a read-only transaction."),
          fix: "Use execute for writes when it is available; query only reads data.",
        })
    ),
    Match.when(
      "timeout",
      () =>
        new DataError({
          code: "E-DATA-TIMEOUT",
          message: say("The database stopped the query at its time limit or on request."),
          fix: "Narrow the query and try again.",
        })
    ),
    Match.when(
      "unreachable",
      () =>
        new DataError({
          code: "E-DATA-UNREACHABLE",
          message: say("Polaris couldn't connect to this data source, or lost the connection."),
          fix: "The user can check this data source in Data (⌘4).",
        })
    ),
    Match.when("statement", () => {
      const line = mysqlLine(theirs, location, agent !== undefined);

      const place =
        told?.inStatement === false ? undefined : placeOf(fields.position, location, line);

      return new DataError({
        code: "E-DATA-SQL",
        message: scrubCredentials(
          told === undefined ? userText(theirs, location, line) : placed(told.message, place),
          known
        ),
        fix: `Check the statement and parameter types.${told?.withheld === true ? ` ${WITHHELD}` : ""}`,
        ...place,
      });
    }),
    Match.exhaustive
  );
}
