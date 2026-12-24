import type { ConstellationId } from "@polaris/protocol";
import { Context, Effect, Layer } from "effect";
import { frameInline } from "../delivery/framing.ts";
import type { IgnoredFiles } from "./ignored.ts";

/** The ignored files a removal deleted, by name: they were in no commit (V-4). */
const ignoredText = (ignored: IgnoredFiles | undefined) => {
  if (ignored === undefined) return "";

  const more = ignored.total - ignored.paths.length;

  return `; git-ignored files deleted with it: ${ignored.paths.map(frameInline).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

/** One worktree a cleanup looked at: removed (with a `reason` when files are left), or kept with one. */
export interface CleanupResult {
  readonly taskId: string;
  readonly worktree: string;
  readonly removed: boolean;
  readonly reason: string | null;
  /** Git-ignored files that went with a removed worktree. */
  readonly ignored?: IgnoredFiles;
}

interface Report {
  /** The commit whose events triggered it; null for a worker Host's mirror of the owner. */
  readonly sequence: number | null;
  readonly results: ReadonlyArray<CleanupResult>;
}

/** The cleanup's lines for a tool result or status. */
export const cleanupText = (results: ReadonlyArray<CleanupResult>): string => {
  const removed = results.filter((r) => r.removed);
  const kept = results.filter((r) => !r.removed);

  return [
    `Worktree cleanup: removed ${removed.length}, kept ${kept.length} (branches kept).`,
    ...removed.map((r) =>
      r.reason === null
        ? `- removed ${r.taskId} ${frameInline(r.worktree)}${ignoredText(r.ignored)}`
        : `- partly removed ${r.taskId} ${frameInline(r.worktree)}: ${frameInline(r.reason)}${ignoredText(r.ignored)}`
    ),
    ...kept.map(
      (r) =>
        `- kept ${r.taskId} ${frameInline(r.worktree)}: ${r.reason === null ? "unknown" : frameInline(r.reason)}`
    ),
  ].join("\n");
};

/** The last worktree cleanup of each Constellation, while this Daemon runs. */
export class CleanupReports extends Context.Service<
  CleanupReports,
  {
    readonly record: (
      id: ConstellationId,
      sequence: number | null,
      results: ReadonlyArray<CleanupResult>
    ) => Effect.Effect<void>;
    /** The report the commit at `sequence` triggered, if it looked at any worktree. */
    readonly forCommit: (
      id: ConstellationId,
      sequence: number | null
    ) => Effect.Effect<ReadonlyArray<CleanupResult> | null>;
    readonly last: (id: ConstellationId) => Effect.Effect<ReadonlyArray<CleanupResult> | null>;
  }
>()("polaris/constellation/CleanupReports") {
  static readonly layer = Layer.sync(CleanupReports, () => {
    const reports = new Map<ConstellationId, Report>();

    return CleanupReports.of({
      record: (id, sequence, results) =>
        Effect.sync(() => {
          if (results.length > 0) reports.set(id, { sequence, results });
        }),
      forCommit: (id, sequence) =>
        Effect.sync(() => {
          const report = reports.get(id);

          return sequence !== null && report?.sequence === sequence ? report.results : null;
        }),
      last: (id) => Effect.sync(() => reports.get(id)?.results ?? null),
    });
  });
}
