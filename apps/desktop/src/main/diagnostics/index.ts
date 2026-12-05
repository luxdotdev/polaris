/**
 * Export diagnostics (Settings → Hosts, ENG-1133): the Host's Daemon sends its redacted logs and
 * Turns, this app adds its own crash log, redacted here, and one zip goes where the user picks.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type DiagnosticsFile, type RedactionContext, redactDiagnostics } from "@polaris/protocol";
import { Effect, Schema, SubscriptionRef } from "effect";
import type { DiagnosticsExport } from "../../shared/diagnosticsContract.ts";
import { CRASH_LOG, CRASH_LOG_PREVIOUS } from "../crashes/log.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";
import { zip } from "./zip.ts";

export interface DiagnosticsSaver {
  /** This app's logs directory, where the crash log lives. */
  readonly logsDir: string;
  readonly redaction: RedactionContext;
  /** The native save panel; null when the user cancels. */
  readonly choosePath: (defaultName: string) => Promise<string | null>;
  readonly reveal: (path: string) => void;
  readonly now: () => Date;
}

const readOr = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

/** The crash log, its rolled-over part first; a note when this app has recorded no crash. */
export const crashLogText = (saver: Pick<DiagnosticsSaver, "logsDir" | "redaction">) => {
  const text = [CRASH_LOG_PREVIOUS, CRASH_LOG]
    .map((name) => readOr(join(saver.logsDir, name)))
    .join("");

  return text === "" ? "No crashes recorded.\n" : redactDiagnostics(text, saver.redaction);
};

const slug = (label: string) =>
  label
    .toLowerCase()
    .replace(/[^a-z\d]+/g, "-")
    .replace(/^-|-$/g, "") || "host";

const stamp = (at: Date) => at.toISOString().slice(0, 16).replace(/[:T]/g, "-");

class ExportFailed extends Schema.TaggedError<ExportFailed>()("ExportFailed", {
  message: Schema.String,
}) {}

const failed = (message: string) => new ExportFailed({ message });

const daemonFiles = (hostKey: string) =>
  HostDirectory.use((dir) =>
    Effect.gen(function* () {
      const connection = yield* dir.connection(hostKey);
      const status = yield* SubscriptionRef.get(connection.status);

      if (status.state !== "connected") {
        return yield* Effect.fail(failed("Connect to this host to export its diagnostics"));
      }

      if (!status.capabilities.includes("host.diagnostics")) {
        return yield* Effect.fail(failed("Update this host's daemon to export its diagnostics"));
      }

      const session = yield* connection.session;

      return {
        label: dir.entry(hostKey)?.label ?? hostKey,
        bundle: yield* session.client["host.diagnostics.export"]({}),
      };
    })
  );

/** Asks the Host, then saves the zip; null when the user cancels the save panel. */
export const exportDiagnostics = (hostKey: string, saver: DiagnosticsSaver) =>
  Effect.gen(function* () {
    const { label, bundle } = yield* daemonFiles(hostKey);
    const at = saver.now();
    const fileName = `polaris-diagnostics-${slug(label)}-${stamp(at)}.zip`;
    const path = yield* Effect.promise(() => saver.choosePath(fileName));

    if (path === null) return null;

    const files: ReadonlyArray<Pick<DiagnosticsFile, "name" | "text">> = [
      ...bundle.files,
      { name: "desktop-crashes.log", text: crashLogText(saver) },
    ];

    yield* Effect.try({
      try: () => writeFileSync(path, zip(files, at)),
      catch: () => failed(`Couldn't save ${basename(path)}`),
    });
    saver.reveal(path);

    return {
      path,
      fileName: basename(path),
      files: files.map((file) => file.name),
      turns: bundle.turns,
    } satisfies DiagnosticsExport;
  }).pipe(Effect.mapError(toIpcError));
