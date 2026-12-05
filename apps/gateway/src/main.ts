import { Effect, Redacted, Schedule } from "effect";
import { readConfig } from "./config.ts";
import { migrateDatabase, openDatabase } from "./db/index.ts";
import { vaultFor } from "./keys/vault.ts";
import { stdoutLog } from "./log.ts";
import { MAX_BODY_BYTES, REQUEST_BUDGET_MS } from "./mcp/http.ts";
import { gatewayServer } from "./server.ts";

const config = await Effect.runPromise(readConfig);

const vault = await vaultFor(config.kmsKey, process.env);

const { db } = openDatabase(Redacted.value(config.databaseUrl));

// Postgres may still be starting beside it: retry for a minute.
await Effect.runPromise(
  Effect.tryPromise(() => migrateDatabase(db)).pipe(
    Effect.tapError(() => Effect.logWarning("Postgres isn't ready; retrying")),
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 30 })
  )
);

const gateway = gatewayServer({ config, db, vault, log: stdoutLog });

// `session` holds a call up to 45 s; Bun's default idle timeout is 10 s.
const http = Bun.serve({
  port: config.port,
  idleTimeout: REQUEST_BUDGET_MS / 1000 + 10,
  maxRequestBodySize: MAX_BODY_BYTES,
  fetch: gateway.fetch,
});

stdoutLog("gateway.start", { port: http.port ?? config.port });

process.on("SIGTERM", () => {
  gateway.close();
  void http.stop().then(() => process.exit(0));
});
