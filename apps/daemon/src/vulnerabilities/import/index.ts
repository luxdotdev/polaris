/**
 * Importing a scanner's report into a Workspace's Vulnerabilities (ENG-1087): read it from
 * the Host, then hand the decider's `Import` command a report it decides in one commit.
 */
import { basename } from "node:path";
import { Effect } from "effect";
import { readCodexSecurity } from "./codexSecurity.ts";
import { type ImportPath, readImport } from "./read.ts";
import { IMPORT_LIMITS, type ImportedReport, importRefused } from "./report.ts";
import { readSarif } from "./sarif.ts";

export { decideImport, importOutcome } from "./decide.ts";

export { IMPORT_LIMITS, type ImportedRecord, type ImportedReport } from "./report.ts";

export interface LoadImport extends ImportPath {
  /** The Workspace's root, to make a report's absolute paths relative. */
  readonly root: string;
}

/** The report at `path`, read and parsed whole, or why nothing of it is imported. */
export const loadImport = (input: LoadImport) =>
  Effect.gen(function* () {
    const { files, digest, absolute } = yield* readImport(input);
    const label = basename(absolute);

    const report: ImportedReport =
      files.kind === "sarif"
        ? yield* readSarif({ json: files.file.json, root: input.root, digest, label })
        : yield* readCodexSecurity({
            findings: files.findings.json,
            coverage: files.coverage?.json ?? null,
            manifest: files.manifest?.json ?? null,
            root: input.root,
            digest,
            label,
          });

    if (report.records.length > IMPORT_LIMITS.records)
      return yield* importRefused(
        `${label} holds ${report.records.length} results to record; an import takes at most ${IMPORT_LIMITS.records}`,
        "Split the scan, or filter it to security results first."
      );

    return report;
  });
