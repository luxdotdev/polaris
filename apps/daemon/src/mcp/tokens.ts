import { Database } from "bun:sqlite";
import { chmodSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import {
  type AttemptId,
  ConstellationId,
  type SessionId,
  type WorkspaceId,
} from "@polaris/protocol";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { McpBinding } from "./binding.ts";
import { EventStore } from "../store/EventStore.ts";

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

export class McpTokens extends Context.Service<
  McpTokens,
  {
    readonly issue: (binding: McpBinding) => Effect.Effect<string, McpTokenError>;
    readonly authenticate: (token: string) => Effect.Effect<McpBinding | null, McpTokenError>;
    /** Revoke the Constellation's worker bindings (on archive). */
    readonly revokeWorkers: (id: ConstellationId) => Effect.Effect<void, McpTokenError>;
    /** Rebind its Lead and Plain bindings as `Lead` with a fresh `next` id to start under. */
    readonly closeLeads: (id: ConstellationId) => Effect.Effect<void, McpTokenError>;
    /** Move the session's closed Lead bindings whose `next` is this id onto it, once started. */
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
    readonly revokeSession: (sessionId: SessionId) => Effect.Effect<void, McpTokenError>;
    readonly revokeAttempt: (attemptId: AttemptId) => Effect.Effect<void, McpTokenError>;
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
              onSome: (binding) => [{ hash: row.hash, binding }],
            })
          );

        const rebind = (hash: string, binding: McpBinding) =>
          db
            .query("UPDATE mcp_bindings SET binding = ?, constellation_id = ? WHERE hash = ?")
            .run(JSON.stringify(binding), binding.constellationId, hash);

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
          authenticate: (token) =>
            run(() => {
              if (!/^[a-f0-9]{64}$/.test(token)) return null;

              const row = decodeRow(
                db
                  .query("SELECT binding FROM mcp_bindings WHERE hash = ? AND revoked = 0")
                  .get(digest(token))
              );

              return Option.isSome(row) ? Option.getOrNull(decodeBinding(row.value.binding)) : null;
            }),
          revokeWorkers: (id) =>
            run(() => {
              db.query(
                "UPDATE mcp_bindings SET revoked = 1 WHERE constellation_id = ? AND attempt_id IS NOT NULL"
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
                if (McpBinding.isAnyOf(["Lead"])(row.binding) && row.binding.next === id)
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
          revokeSession: (id) =>
            run(() => {
              db.query("UPDATE mcp_bindings SET revoked = 1 WHERE session_id = ?").run(id);
            }),
          revokeAttempt: (id) =>
            run(() => {
              db.query("UPDATE mcp_bindings SET revoked = 1 WHERE attempt_id = ?").run(id);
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
 * (ADR 0122), else its closed Lead binding advances onto the new id.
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
