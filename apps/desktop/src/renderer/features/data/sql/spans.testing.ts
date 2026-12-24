/** The Daemon's reading of a statement, to hold the card's colours against. */
import type { DataEngine } from "@polaris/protocol";
import { type ReadMode, readTokens } from "../../../../../../daemon/src/data/readTokens.ts";
import { sqlSpans } from "./spans.ts";

/** Every way each engine reads SQL through the Daemon, whose sessions set or read these. */
export const MODES: Record<DataEngine, ReadonlyArray<ReadMode>> = {
  postgres: [{ engine: "postgres", standardConformingStrings: true }],
  mysql: ["", "ANSI_QUOTES", "NO_BACKSLASH_ESCAPES", "ANSI_QUOTES,NO_BACKSLASH_ESCAPES"].map(
    (sqlMode) => ({ engine: "mysql", sqlMode })
  ),
  sqlite: [{ engine: "sqlite" }],
};

/** Code by the Daemon's reading that this one shows as a comment or a string; empty when safe. */
export const misread = (sql: string, engine: DataEngine | null, modes: ReadonlyArray<ReadMode>) => {
  const quietAt = new Set(
    sqlSpans(sql, engine)
      .filter(({ kind }) => kind === "comment" || kind === "string")
      .flatMap(({ start, end }) => Array.from({ length: end - start }, (_, i) => start + i))
  );

  return modes.flatMap((mode) =>
    (readTokens(sql, mode) ?? []).flatMap(({ kind, start, end }) =>
      kind !== "literal" &&
      Array.from({ length: end - start }).some((_, i) => quietAt.has(start + i))
        ? [`${JSON.stringify(mode)}: ${sql.slice(start, end)}`]
        : []
    )
  );
};
