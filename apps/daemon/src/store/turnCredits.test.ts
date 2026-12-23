/** A Turn's start reads only its own session's Turns, however many the Host has (ENG-1328). */
import { expect, test } from "bun:test";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { SessionId } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { MigrationsLayer } from "./migrations.ts";
import { turnSenderRows } from "./turnCredits.ts";

test("a session's senders come from two covering index ranges, then rows by sequence", async () => {
  const steps = await Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      return yield* sql<{ detail: string }>`
        EXPLAIN QUERY PLAN ${turnSenderRows(sql, SessionId.make("s"), 100)}`;
    }).pipe(
      Effect.provide(
        MigrationsLayer.pipe(Layer.provideMerge(SqliteClient.layer({ filename: ":memory:" })))
      )
    )
  );

  const reads = steps.map((step) => step.detail).filter((detail) => /\bevents\b/.test(detail));

  const onIndexesOnly = reads.filter((detail) => detail.includes("USING COVERING INDEX"));

  expect(onIndexesOnly.some((detail) => detail.includes("events_type (event_type=?"))).toBe(true);
  expect(onIndexesOnly.some((detail) => detail.includes("events_session (session_id=?"))).toBe(
    true
  );
  expect(reads.filter((detail) => !onIndexesOnly.includes(detail))).toEqual([
    "SEARCH events USING INTEGER PRIMARY KEY (rowid=?)",
  ]);
});
