/**
 * Export diagnostics (ENG-1133): the Daemon's logs, a summary of the Host and `turns.csv`,
 * each redacted here before it leaves the Host. The Desktop App adds its crash log and saves.
 */
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  DaemonRpcs,
  DiagnosticsBundle,
  DiagnosticsError,
  DiagnosticsFile,
  environmentSecrets,
  type RedactionContext,
  redactDiagnostics,
} from "@polaris/protocol";
import { Effect } from "effect";
import { paths } from "../paths.ts";
import { EventStore } from "../store/EventStore.ts";
import { DAEMON_VERSION } from "../transport/hostInfo.ts";
import { failuresOf, recentTurns, turnsCsv } from "./turns.ts";

/** The newest part of each log, so the bundle stays small enough to send. */
export const LOG_TAIL_BYTES = 1024 * 1024;

const MAX_LOGS = 8;

export interface DiagnosticsOptions {
  readonly logsDir: string;
  readonly redaction: RedactionContext;
  readonly now: Date;
}

const tail = async (path: string) => {
  const file = await open(path, "r");

  try {
    const size = (await file.stat()).size;
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const text = buffer.subarray(0, bytesRead).toString("utf8");

    // A cut log starts at its first whole line.
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } finally {
    await file.close();
  }
};

const readLogs = (dir: string) =>
  Effect.tryPromise({
    try: async () => {
      const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });

      const logs = names.filter((name) => /^[\w.-]+\.log$/.test(name)).sort();

      return Promise.all(
        logs.slice(0, MAX_LOGS).map(async (name) => ({ name, text: await tail(join(dir, name)) }))
      );
    },
    catch: () => new DiagnosticsError({ message: "The Daemon's logs couldn't be read" }),
  });

const summary = (options: DiagnosticsOptions, turns: number) =>
  [
    `Polaris Daemon ${DAEMON_VERSION}`,
    `Platform: ${process.platform}-${process.arch}`,
    `Exported: ${options.now.toISOString()}`,
    `Turns in turns.csv: ${turns} (newest first)`,
    "",
    "Logs are cut to their newest 1 MB. Secrets, tokens, environment values and URLs are",
    "redacted, and the home directory reads as ~.",
    "",
  ].join("\n");

/** The redacted bundle, from the store's model and the files in `logsDir`. */
export const diagnosticsBundle = (options: DiagnosticsOptions) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const model = yield* store.model;
    const recent = recentTurns(model);
    const failed = recent.filter(({ turn }) => turn.status === "failed");

    const items = yield* store
      .readTurnItems({ turnIds: failed.map(({ turn }) => turn.id), upTo: model.sequence })
      .pipe(
        Effect.mapError(() => new DiagnosticsError({ message: "Recent Turns couldn't be read" }))
      );

    const failures = failuresOf(items);
    const rows = recent.map((row) => ({ ...row, failure: failures.get(row.turn.id) ?? null }));
    const logs = yield* readLogs(options.logsDir);

    const files = [
      { name: "README.txt", text: summary(options, rows.length) },
      { name: "turns.csv", text: turnsCsv(rows) },
      ...logs,
    ];

    return DiagnosticsBundle.make({
      files: files.map((file) =>
        DiagnosticsFile.make({
          name: file.name,
          text: redactDiagnostics(file.text, options.redaction),
        })
      ),
      turns: rows.length,
    });
  });

export const DiagnosticsRpcHandlers = DaemonRpcs.toLayerHandler(
  "host.diagnostics.export",
  Effect.map(
    Effect.context<EventStore>(),
    (context) => () =>
      Effect.provide(
        Effect.suspend(() =>
          diagnosticsBundle({
            logsDir: paths().logs,
            redaction: { home: homedir(), secrets: environmentSecrets(process.env) },
            now: new Date(),
          })
        ),
        context
      )
  )
);
