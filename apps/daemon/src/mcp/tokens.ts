import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import {
  type AttemptId,
  ConstellationId,
  type SessionId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Context, Effect, Layer, Option, Predicate, PubSub, Schema } from "effect";
import { McpBinding } from "./binding.ts";
import { type AttemptRevocation, Revocation, type SessionRevocation } from "./revocation.ts";
import { EventStore } from "../store/EventStore.ts";
import type { TurnRetryGuard } from "../harness/HarnessDriver.ts";

export class McpTokenError extends Schema.TaggedError<McpTokenError>()("McpTokenError", {
  message: Schema.String,
}) {}

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

const Row = Schema.Struct({ binding: Schema.String });

const decodeRow = Schema.decodeUnknownOption(Row);

const decodeRows = Schema.decodeUnknownSync(
  Schema.Array(Schema.Struct({ hash: Schema.String, binding: Schema.String }))
);

const decodeBinding = Schema.decodeUnknownOption(Schema.fromJsonString(McpBinding));

const RevokedRow = Schema.Struct({ reason: Schema.NullOr(Schema.String) });

const decodeRevokedRow = Schema.decodeUnknownOption(RevokedRow);

const decodeRevocation = Schema.decodeUnknownOption(Revocation);

/** Which Visualization ids each Agent Session's `visualize` calls returned. */
export interface VisualizationLog {
  readonly record: (sessionId: SessionId, id: string) => Effect.Effect<void, McpTokenError>;
  readonly shown: (sessionId: SessionId, id: string) => Effect.Effect<boolean, McpTokenError>;
}

/** The listener's last port: a Harness that outlives the Daemon keeps calling it. */
export interface EndpointPort {
  readonly read: Effect.Effect<number | null, McpTokenError>;
  readonly record: (port: number) => Effect.Effect<void, McpTokenError>;
}

const PortRow = Schema.Struct({ port: Schema.Int });

const decodePortRow = Schema.decodeUnknownOption(PortRow);

const watchWorkerBinding = (
  authenticate: McpTokens["Service"]["authenticate"],
  revocations: PubSub.PubSub<void>,
  token: string
): Effect.Effect<TurnRetryGuard> =>
  Effect.gen(function* () {
    const current = authenticate(token).pipe(Effect.orElseSucceed(() => null));
    const original = yield* current;

    const canRetry = Effect.map(
      current,
      (binding) =>
        original !== null &&
        binding !== null &&
        McpBinding.guards.Worker(original) &&
        McpBinding.guards.Worker(binding) &&
        original.attemptId === binding.attemptId &&
        original.constellationId === binding.constellationId &&
        original.sessionId === binding.sessionId
    );

    const awaitCancellation = Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* PubSub.subscribe(revocations);

        while (yield* canRetry) yield* PubSub.take(changes);
      })
    );

    return { canRetry, awaitCancellation };
  });

export class McpTokens extends Context.Service<
  McpTokens,
  {
    readonly issue: (binding: McpBinding) => Effect.Effect<string, McpTokenError>;
    readonly authenticate: (token: string) => Effect.Effect<McpBinding | null, McpTokenError>;
    /** Capture the currently authenticated Worker binding, including after a SendBack rebind. */
    readonly workerRetryGuard: (token: string) => Effect.Effect<TurnRetryGuard>;
    /** Recheck the local token without yielding at a Shared Memory commit. */
    readonly authenticateNow: (token: string) => McpBinding | null;
    /** Why a known token's binding closed; null for a live or unknown token. */
    readonly revocation: (token: string) => Effect.Effect<Revocation | null, McpTokenError>;
    /**
     * Move the session's closed Worker bindings in this Constellation onto its new Attempt, so a
     * sent-back worker's next Attempt answers on the URL it already holds (ENG-1149).
     */
    readonly continueWorker: (
      sessionId: SessionId,
      constellationId: ConstellationId,
      attemptId: AttemptId
    ) => Effect.Effect<void, McpTokenError>;
    /** Revoke the Constellation's worker bindings (on archive). */
    readonly revokeWorkers: (id: ConstellationId) => Effect.Effect<void, McpTokenError>;
    /** Rebind its Lead and Plain bindings as `Lead` with a fresh `next` id to start under. */
    readonly closeLeads: (id: ConstellationId) => Effect.Effect<void, McpTokenError>;
    /** Move the session's closed Lead bindings whose `next` is this id, and its Plain one, onto it as Lead. */
    readonly advanceLeads: (
      sessionId: SessionId,
      id: ConstellationId
    ) => Effect.Effect<void, McpTokenError>;
    /** Rebind the session's Plain or closed Lead binding as Navigator of the id it started. */
    readonly navigate: (
      sessionId: SessionId,
      id: ConstellationId,
      workspaceId: WorkspaceId
    ) => Effect.Effect<void, McpTokenError>;
    /** Return the session's Navigator bindings on this id to Plain, with a fresh id to start. */
    readonly releaseNavigator: (
      sessionId: SessionId,
      id: ConstellationId
    ) => Effect.Effect<void, McpTokenError>;
    readonly revokeSession: (
      sessionId: SessionId,
      reason?: SessionRevocation
    ) => Effect.Effect<void, McpTokenError>;
    readonly revokeAttempt: (
      attemptId: AttemptId,
      reason?: AttemptRevocation
    ) => Effect.Effect<void, McpTokenError>;
    /** The Visualizations `visualize` showed, by session, so `replaces` outlives a restart. */
    readonly visualizations: VisualizationLog;
    /** The port the Host's MCP listener last bound, so the next Daemon can keep its URLs (ADR 0121). */
    readonly listenPort: EndpointPort;
  }
>()("polaris/mcp/Tokens") {
  static layer(path: string) {
    return Layer.effect(
      McpTokens,
      Effect.gen(function* () {
        const db = yield* Effect.acquireRelease(
          Effect.try({
            try: () => {
              const database = new Database(path, { create: true });
              chmodSync(path, 0o600);

              return database;
            },
            catch: () => new McpTokenError({ message: "Could not open MCP bindings" }),
          }),
          (database) => Effect.sync(() => database.close())
        );

        db.exec(`CREATE TABLE IF NOT EXISTS mcp_bindings (
        hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, constellation_id TEXT NOT NULL, attempt_id TEXT,
        binding TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
      )`);

        if (
          !db
            .query("SELECT name FROM pragma_table_info('mcp_bindings')")
            .all()
            .some((column) => Predicate.hasProperty(column, "name") && column.name === "reason")
        )
          db.exec("ALTER TABLE mcp_bindings ADD COLUMN reason TEXT");
        db.exec(
          "CREATE TABLE IF NOT EXISTS mcp_endpoint (id INTEGER PRIMARY KEY CHECK (id = 1), port INTEGER NOT NULL)"
        );
        db.exec(`CREATE TABLE IF NOT EXISTS mcp_visualizations (
        session_id TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (session_id, id)
      )`);

        const run = <A>(body: () => A) =>
          Effect.try({
            try: body,
            catch: () => new McpTokenError({ message: "Could not access MCP bindings" }),
          });

        const revocations = yield* PubSub.sliding<void>(1);

        const revoke = (body: () => void) =>
          run(body).pipe(Effect.andThen(PubSub.publish(revocations, undefined)), Effect.asVoid);

        const leadRows = (where: "constellation_id" | "session_id", value: string) =>
          decodeRows(
            db
              .query(
                `SELECT hash, binding FROM mcp_bindings WHERE ${where} = ? AND attempt_id IS NULL AND revoked = 0`
              )
              .all(value)
          ).flatMap((row) =>
            Option.match(decodeBinding(row.binding), {
              onNone: () => [],
              onSome: (binding) =>
                McpBinding.isAnyOf(["Plain"])(binding) && binding.sessionToolsOnly === true
                  ? []
                  : [{ hash: row.hash, binding }],
            })
          );

        const rebind = (hash: string, binding: McpBinding) =>
          db
            .query("UPDATE mcp_bindings SET binding = ?, constellation_id = ? WHERE hash = ?")
            .run(JSON.stringify(binding), binding.constellationId, hash);

        const authenticate = (token: string) => {
          if (!/^[a-f0-9]{64}$/.test(token)) return null;

          const row = decodeRow(
            db
              .query("SELECT binding FROM mcp_bindings WHERE hash = ? AND revoked = 0")
              .get(digest(token))
          );

          return Option.isSome(row) ? Option.getOrNull(decodeBinding(row.value.binding)) : null;
        };

        const authenticateRun: McpTokens["Service"]["authenticate"] = (token) =>
          run(() => authenticate(token));

        return McpTokens.of({
          issue: (binding) =>
            run(() => {
              const token = randomBytes(32).toString("hex");

              const attemptId = McpBinding.isAnyOf(["Worker", "Inspector"])(binding)
                ? binding.attemptId
                : null;

              db.query(
                "INSERT INTO mcp_bindings (hash, session_id, constellation_id, attempt_id, binding) VALUES (?, ?, ?, ?, ?)"
              ).run(
                digest(token),
                binding.sessionId,
                binding.constellationId,
                attemptId,
                JSON.stringify(binding)
              );

              return token;
            }),
          authenticate: authenticateRun,
          workerRetryGuard: (token) => watchWorkerBinding(authenticateRun, revocations, token),
          authenticateNow: (token) => {
            try {
              return authenticate(token);
            } catch {
              return null;
            }
          },
          revocation: (token) =>
            run(() => {
              if (!/^[a-f0-9]{64}$/.test(token)) return null;

              const row = decodeRevokedRow(
                db
                  .query("SELECT reason FROM mcp_bindings WHERE hash = ? AND revoked = 1")
                  .get(digest(token))
              );

              if (Option.isNone(row)) return null;

              // A row revoked before reasons were kept reads as a plain revocation.
              return Option.getOrElse(
                decodeRevocation(row.value.reason),
                (): Revocation => "revoked"
              );
            }),
          continueWorker: (sessionId, constellationId, attemptId) =>
            run(() => {
              const rows = decodeRows(
                db
                  .query(
                    "SELECT hash, binding FROM mcp_bindings WHERE session_id = ? AND constellation_id = ? AND revoked = 1 AND reason IN ('accepted', 'sent-back', 'settled')"
                  )
                  .all(sessionId, constellationId)
              );

              for (const row of rows)
                if (Option.exists(decodeBinding(row.binding), McpBinding.isAnyOf(["Worker"])))
                  db.query(
                    "UPDATE mcp_bindings SET binding = ?, attempt_id = ?, revoked = 0, reason = NULL WHERE hash = ?"
                  ).run(
                    JSON.stringify(
                      McpBinding.cases.Worker.make({ sessionId, constellationId, attemptId })
                    ),
                    attemptId,
                    row.hash
                  );
            }),
          revokeWorkers: (id) =>
            revoke(() => {
              db.query(
                "UPDATE mcp_bindings SET revoked = 1, reason = 'constellation-archived' WHERE constellation_id = ? AND attempt_id IS NOT NULL"
              ).run(id);
            }),
          closeLeads: (id) =>
            run(() => {
              for (const row of leadRows("constellation_id", id)) {
                // A replayed close keeps its `next`; a Navigator returns to Plain on its own event.
                if (
                  McpBinding.isAnyOf(["Navigator"])(row.binding) ||
                  (McpBinding.isAnyOf(["Lead"])(row.binding) && row.binding.next !== undefined)
                )
                  continue;
                rebind(
                  row.hash,
                  McpBinding.cases.Lead.make({
                    sessionId: row.binding.sessionId,
                    constellationId: id,
                    next: ConstellationId.make(crypto.randomUUID()),
                  })
                );
              }
            }),
          advanceLeads: (sessionId, id) =>
            run(() => {
              for (const row of leadRows("session_id", sessionId))
                if (
                  (McpBinding.isAnyOf(["Lead"])(row.binding) && row.binding.next === id) ||
                  (McpBinding.isAnyOf(["Plain"])(row.binding) && row.binding.constellationId === id)
                )
                  rebind(row.hash, McpBinding.cases.Lead.make({ sessionId, constellationId: id }));
            }),
          navigate: (sessionId, id, workspaceId) =>
            run(() => {
              for (const row of leadRows("session_id", sessionId)) {
                const { binding } = row;

                const starter =
                  (McpBinding.isAnyOf(["Plain"])(binding) && binding.constellationId === id) ||
                  (McpBinding.isAnyOf(["Lead"])(binding) && binding.next === id);

                if (starter)
                  rebind(
                    row.hash,
                    McpBinding.cases.Navigator.make({ sessionId, constellationId: id, workspaceId })
                  );
              }
            }),
          releaseNavigator: (sessionId, id) =>
            run(() => {
              for (const { hash, binding } of leadRows("session_id", sessionId))
                if (McpBinding.isAnyOf(["Navigator"])(binding) && binding.constellationId === id)
                  rebind(
                    hash,
                    McpBinding.cases.Plain.make({
                      sessionId,
                      constellationId: ConstellationId.make(crypto.randomUUID()),
                      workspaceId: binding.workspaceId,
                    })
                  );
            }),
          revokeSession: (id, reason = "session-archived") =>
            revoke(() => {
              db.query("UPDATE mcp_bindings SET revoked = 1, reason = ? WHERE session_id = ?").run(
                reason,
                id
              );
            }),
          revokeAttempt: (id, reason = "settled") =>
            revoke(() => {
              db.query("UPDATE mcp_bindings SET revoked = 1, reason = ? WHERE attempt_id = ?").run(
                reason,
                id
              );
            }),
          listenPort: {
            read: run(() =>
              Option.match(decodePortRow(db.query("SELECT port FROM mcp_endpoint").get()), {
                onNone: () => null,
                onSome: (row) => row.port,
              })
            ),
            record: (port) =>
              run(() => {
                db.query("INSERT OR REPLACE INTO mcp_endpoint (id, port) VALUES (1, ?)").run(port);
              }),
          },
          visualizations: {
            record: (sessionId, id) =>
              run(() => {
                db.query(
                  "INSERT OR IGNORE INTO mcp_visualizations (session_id, id) VALUES (?, ?)"
                ).run(sessionId, id);
              }),
            shown: (sessionId, id) =>
              run(
                () =>
                  db
                    .query("SELECT 1 FROM mcp_visualizations WHERE session_id = ? AND id = ?")
                    .get(sessionId, id) !== null
              ),
          },
        });
      })
    );
  }
}

/**
 * What follows a `plan` start: the caller becomes the Navigator when the graph names it so
 * (ADR 0124), else its closed Lead binding advances onto the new id.
 */
export const leadStarted = Effect.gen(function* () {
  const tokens = yield* McpTokens;
  const store = yield* Effect.serviceOption(EventStore);

  return (sessionId: SessionId, id: ConstellationId): Effect.Effect<void> =>
    Effect.ignore(
      Effect.gen(function* () {
        const graph = Option.isSome(store)
          ? (yield* store.value.model).constellations.get(id)?.graph
          : undefined;

        if (graph !== undefined && graph.navigatorSessionId === sessionId)
          return yield* tokens.navigate(sessionId, id, graph.workspaceId);

        return yield* tokens.advanceLeads(sessionId, id);
      })
    );
});
