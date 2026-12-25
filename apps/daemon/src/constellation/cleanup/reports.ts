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

/** One worktree of a cleanup: removed (with a `reason` when files are left), kept with one, or open. */
export interface CleanupResult {
  readonly taskId: string;
  readonly worktree: string;
  readonly removed: boolean;
  readonly reason: string | null;
  /** Git-ignored files that went with a removed worktree. */
  readonly ignored?: IgnoredFiles;
  /** Not settled yet: this cleanup hasn't finished with it, or someone else holds it. */
  readonly open?: "cleaning" | "held";
}

/** `results`, each one still open taking the outcome `settles` picks from `others`. */
const settledBy = (
  results: ReadonlyArray<CleanupResult>,
  others: ReadonlyArray<CleanupResult>,
  settles: (other: CleanupResult) => boolean
): ReadonlyArray<CleanupResult> =>
  results.map((result) =>
    result.open === undefined
      ? result
      : (others.find((o) => o.worktree === result.worktree && settles(o)) ?? result)
  );

interface Report {
  /** The commit whose events triggered it; null for a worker Host's mirror of the owner. */
  readonly sequence: number | null;
  readonly results: ReadonlyArray<CleanupResult>;
}

const ReportToCaller = Context.Reference<(id: ConstellationId, report: Report) => void>(
  "polaris/constellation/ReportCleanupToCaller",
  { defaultValue: () => () => undefined }
);

/** Captures this command's report independently of the report held for status. */
export const captureCleanup = (
  id: ConstellationId,
  sequence: number | null,
  afterCommit: Effect.Effect<void>
) =>
  Effect.suspend(() => {
    let captured: ReadonlyArray<CleanupResult> = [];

    return afterCommit.pipe(
      Effect.provideService(ReportToCaller, (reportedId, report) => {
        if (reportedId === id && sequence !== null && report.sequence === sequence)
          captured = report.results;
      }),
      Effect.map(() => captured)
    );
  });

/** The cleanup's lines for a tool result or status. */
export const cleanupText = (results: ReadonlyArray<CleanupResult>): string => {
  const removed = results.filter((r) => r.removed);
  const cleaning = results.filter((r) => r.open === "cleaning");
  const kept = results.filter((r) => !r.removed && r.open !== "cleaning");

  return [
    `Worktree cleanup: removed ${removed.length}, kept ${kept.length} (branches kept).`,
    ...(cleaning.length === 0
      ? []
      : [`Still being cleaned: ${cleaning.length}. Read status for how each ends.`]),
    ...removed.map((r) =>
      r.reason === null
        ? `- removed ${r.taskId} ${frameInline(r.worktree)}${ignoredText(r.ignored)}`
        : `- partly removed ${r.taskId} ${frameInline(r.worktree)}: ${frameInline(r.reason)}${ignoredText(r.ignored)}`
    ),
    ...kept.map(
      (r) =>
        `- kept ${r.taskId} ${frameInline(r.worktree)}: ${r.reason === null ? "unknown" : frameInline(r.reason)}`
    ),
    ...cleaning.map((r) => `- still being cleaned ${r.taskId} ${frameInline(r.worktree)}`),
  ].join("\n");
};

/**
 * The last non-empty report by triggering commit; unsequenced reports follow finish order. A cleanup
 * reports as it goes, and one that ends late still settles what a later one found held.
 */
export class CleanupReports extends Context.Service<
  CleanupReports,
  {
    readonly record: (
      id: ConstellationId,
      sequence: number | null,
      results: ReadonlyArray<CleanupResult>
    ) => Effect.Effect<void>;
    readonly last: (id: ConstellationId) => Effect.Effect<ReadonlyArray<CleanupResult> | null>;
  }
>()("polaris/constellation/CleanupReports") {
  static readonly layer = Layer.sync(CleanupReports, () => {
    const reports = new Map<ConstellationId, Report>();

    return CleanupReports.of({
      record: Effect.fnUntraced(function* (id, sequence, results) {
        if (results.length === 0) return;

        const report = { sequence, results };
        const publish = yield* ReportToCaller;
        publish(id, report);

        const last = reports.get(id);
        const previous = last?.sequence ?? null;

        if (last === undefined || previous === null || (sequence !== null && sequence >= previous))
          // An earlier reason to keep one may be out of date; that it was removed is not.
          reports.set(id, {
            sequence,
            results: settledBy(results, last?.results ?? [], (o) => o.removed),
          });
        else
          reports.set(id, {
            sequence: previous,
            results: settledBy(last.results, results, (o) => o.open === undefined),
          });
      }),
      last: (id) => Effect.sync(() => reports.get(id)?.results ?? null),
    });
  });
}
