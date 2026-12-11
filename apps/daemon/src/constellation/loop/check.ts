/**
 * Reads a Loop's exit condition after a Round (ADR 0122). A command runs only while the Lead
 * may run commands unasked; Trust never gates it (ADR 0124).
 */
import {
  type Constellation,
  type ConstellationId,
  type CountSource,
  DISMISSAL_REASON_LABELS,
  ExitCondition,
  type Loop,
  type LoopBasis,
  type LoopCheckProcess,
  LoopReading,
  type PermissionMode,
  SEVERITY_RANK,
  type Severity,
  type TaskId,
  type Vulnerability,
  type VulnerabilityId,
  VIEW_MAX_ENTRIES,
} from "@polaris/protocol";
import { Context, Effect, Exit } from "effect";
import { type LoopProcessHost, startLoopCommand } from "./process.ts";
import { summarize } from "./summary.ts";
import { ownLeadPath } from "../leadCheckout.ts";

export const LOOP_CHECK_TIMEOUT_MS = 10 * 60_000;

/**
 * The Lead's permission modes a Loop's command runs under: the user's rule (README, Loops).
 * It runs outside the Harness's sandbox and its command review, `auto` included.
 */
const UNASKED: ReadonlySet<PermissionMode> = new Set(["auto", "full-access"]);

type CountBasis = Pick<LoopBasis, "head" | "acceptedChanges">;

export interface CountReading extends CountBasis {
  readonly count: number;
  readonly breakdown: ReadonlyArray<{ readonly severity: Severity; readonly count: number }>;
  readonly remaining: ReadonlyArray<{
    id: VulnerabilityId;
    severity: Severity;
    preExisting: boolean;
  }>;
  readonly remainingTotal: number;
  readonly leadDismissed?: ReadonlyArray<LeadDismissedEntry>;
}

/** A record of the Loop its Lead dismissed (ADR 0146); `reopened`: the user reopened it since. */
export interface LeadDismissedEntry {
  readonly id: VulnerabilityId;
  readonly severity: Severity;
  readonly reason: string;
  readonly note: string;
  readonly reopened: boolean;
}

/**
 * Every record of the Loop's library its Lead dismissed: those standing dismissed now, from
 * the log's fold, and those an earlier reading listed that the user has reopened since.
 */
export const leadDismissals = (
  records: ReadonlyArray<Vulnerability>,
  constellationId: ConstellationId,
  earlier: ReadonlyArray<LeadDismissedEntry>
): ReadonlyArray<LeadDismissedEntry> => {
  const byId = new Map(records.map((v) => [v.id, v]));

  const standing = records.flatMap((v) =>
    v.status === "dismissed" && v.dismissal?.lead?.lead.constellationId === constellationId
      ? [
          {
            id: v.id,
            severity: v.severity,
            reason: DISMISSAL_REASON_LABELS[v.dismissal.reason],
            note: v.dismissal.note ?? "",
            reopened: false,
          },
        ]
      : []
  );

  const shown = new Set(standing.map((entry) => entry.id));

  const reopened = earlier.flatMap((entry) => {
    const now = byId.get(entry.id);

    return !shown.has(entry.id) && now?.reopenedByUser === true
      ? [{ ...entry, severity: now.severity, reopened: true }]
      : [];
  });

  return [...standing, ...reopened];
};

const SEVERITIES: ReadonlyArray<Severity> = ["critical", "high", "medium", "low"];

/** Open Vulnerabilities at or above the source's Severity, with how many at each. */
export const countOpen = (
  vulnerabilities: ReadonlyArray<{
    readonly id?: VulnerabilityId;
    readonly severity: Severity;
    readonly status: string;
    readonly preExisting?: boolean | undefined;
  }>,
  of: CountSource,
  basis: CountBasis = { head: null }
): CountReading => {
  const standing = vulnerabilities.filter((v) => v.status === "open");

  const counted = (v: (typeof standing)[number]) =>
    v.preExisting !== true && SEVERITY_RANK[v.severity] <= SEVERITY_RANK[of.severity];

  const open = standing.filter(counted);

  const remaining = standing.flatMap((v) =>
    v.id !== undefined && (v.preExisting === true || v.severity === "low")
      ? [{ id: v.id, severity: v.severity, preExisting: v.preExisting === true }]
      : []
  );

  return {
    ...basis,
    count: open.length,
    remaining: remaining.slice(0, VIEW_MAX_ENTRIES),
    remainingTotal: remaining.length,
    breakdown: SEVERITIES.flatMap((severity) =>
      SEVERITY_RANK[severity] <= SEVERITY_RANK[of.severity]
        ? [{ severity, count: open.filter((v) => v.severity === severity).length }]
        : []
    ),
  };
};

export interface LoopCheckService {
  /** The Loop's checkout: where the lead branch is checked out. A string failure says why not. */
  readonly checkout: (graph: Constellation, leadPath: string) => Effect.Effect<string, string>;
  /** The checkout's head commit, or null when it has none to read. */
  readonly head: (path: string) => Effect.Effect<string | null>;
  /** The count, or null when this Daemon has no source for it. */
  readonly count: (
    graph: Constellation,
    of: CountSource,
    taskId: TaskId
  ) => Effect.Effect<CountReading | null>;
  readonly timeoutMs: number;
  /** How a restart reads this Host's processes and boot; this Host's own when absent. */
  readonly processes?: LoopProcessHost;
  /** How a command is spawned, held; this Host's own way when absent. */
  readonly start?: typeof startLoopCommand;
}

/** What a check reads the Host through; without the composed layer no command ever runs. */
export class LoopChecks extends Context.Reference<LoopCheckService>(
  "polaris/daemon/constellation/LoopChecks",
  {
    defaultValue: () => ({
      checkout: () => Effect.fail("the Loop's checkout is unavailable"),
      head: () => Effect.succeed(null),
      count: () => Effect.succeed(null),
      timeoutMs: LOOP_CHECK_TIMEOUT_MS,
    }),
  }
) {}

export interface LeadSession {
  readonly cwd: string;
  readonly permissionMode: PermissionMode;
}

const notRun = (command: string, summary: string) =>
  LoopReading.cases.Command.make({ command, exitCode: null, summary, count: null });

/** Why the Lead as it stands may not have a command run for it, or null. */
const modeRefusal = (lead: LeadSession | undefined) => {
  if (lead === undefined) return "the lead's session is unavailable";

  return UNASKED.has(lead.permissionMode)
    ? null
    : `the lead's permission mode is ${lead.permissionMode}; it runs in auto or full-access`;
};

/**
 * How a command check ended. `superseded`: the Round it was for moved on, so nothing is read.
 * `moved`: the checkout's head changed while it ran, so its exit code is of no one commit.
 */
export type CommandCheck =
  | { readonly kind: "read"; readonly reading: LoopReading; readonly head: string | null }
  | { readonly kind: "superseded" }
  | { readonly kind: "moved" };

/** What the caller supplies around the spawn: the fold as it stands, and a record of the run. */
export interface CommandHooks<E = never, R = never> {
  /** The Lead right now, or `superseded` when the Loop no longer waits on this check. */
  readonly lead: Effect.Effect<LeadSession | undefined | "superseded", E, R>;
  /** Records the run and the head it will run at, before anything is spawned; false: don't. */
  readonly starting: (head: string | null) => Effect.Effect<boolean, E, R>;
  /** Records the run's process while it is held; false when the run is no longer the Round's. */
  readonly spawned: (process: LoopCheckProcess) => Effect.Effect<boolean, E, R>;
}

/** No fold behind the check: the Lead is as given and nothing records the run. */
export const unhooked = (lead: LeadSession | undefined): CommandHooks => ({
  lead: Effect.succeed(lead),
  starting: () => Effect.succeed(true),
  spawned: () => Effect.succeed(true),
});

const read = (reading: LoopReading, head: string | null = null): CommandCheck => ({
  kind: "read",
  reading,
  head,
});

/**
 * Runs a Loop's command. The Lead's permission mode is read twice: before the checkout is
 * prepared, which can wait, and again right before the run is recorded. The run is recorded before anything is
 * spawned, and its process before the command is let run (`startLoopCommand` holds it).
 */
export const checkCommand = Effect.fnUntraced(function* <E, R>(
  graph: Constellation,
  command: string,
  lead: LeadSession | undefined,
  hooks: CommandHooks<E, R>
) {
  const checks = yield* LoopChecks;
  const early = modeRefusal(lead);

  if (lead === undefined || early !== null)
    return read(notRun(command, early ?? "the lead's session is unavailable"));

  const leadPath = (yield* Effect.promise(() => ownLeadPath(graph, lead.cwd))) ?? lead.cwd;

  const cwd = yield* checks.checkout(graph, leadPath).pipe(
    Effect.match({
      onFailure: (reason) => ({ path: null, reason }),
      onSuccess: (path) => ({ path, reason: "" }),
    })
  );

  if (cwd.path === null) return read(notRun(command, cwd.reason));
  const head = yield* checks.head(cwd.path);
  const now = yield* hooks.lead;

  if (now === "superseded") return { kind: "superseded" } satisfies CommandCheck;
  const late = modeRefusal(now);

  if (late !== null) return read(notRun(command, late));

  // A refused, failed or interrupted record ends here: nothing has been spawned.
  if (!(yield* hooks.starting(head))) return { kind: "superseded" } satisfies CommandCheck;
  const start = checks.start ?? startLoopCommand;
  const run = start({ command, cwd: cwd.path, timeoutMs: checks.timeoutMs });

  if ("failed" in run) return read(notRun(command, run.failed));
  const stop = Effect.promise(() => run.stop());
  const { pid, pgid, started, boot } = run;

  // The process waits: unless its record commits, it is ended having run nothing.
  const recorded = yield* hooks
    .spawned({ pid, pgid, started, boot })
    .pipe(Effect.onExit((exit) => (Exit.isSuccess(exit) && exit.value ? Effect.void : stop)));

  if (!recorded) return { kind: "superseded" } satisfies CommandCheck;

  // Letting it run and reading it share one boundary: an interrupt or a failed release ends it.
  const ran = yield* Effect.tryPromise({
    try: () => run.release().then(() => run.result),
    catch: (error) =>
      `it could not be let run: ${error instanceof Error ? error.message : String(error)}`,
  }).pipe(
    Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : stop)),
    Effect.match({
      onFailure: (reason) => ({ exitCode: null, output: "", reason }),
      onSuccess: (result) => result,
    })
  );

  if (ran.exitCode === null) return read(notRun(command, ran.reason ?? "it did not finish"));

  if ((yield* checks.head(cwd.path)) !== head) return { kind: "moved" } satisfies CommandCheck;

  return read(
    LoopReading.cases.Command.make({
      command,
      exitCode: ran.exitCode,
      ...summarize(ran.output, ran.exitCode),
    }),
    head
  );
});

export const readCount = Effect.fnUntraced(function* (
  graph: Constellation,
  of: CountSource,
  taskId: TaskId
) {
  const counted = yield* (yield* LoopChecks).count(graph, of, taskId);

  if (counted === null)
    return {
      basis: { head: null },
      reading: LoopReading.cases.Count.make({
        count: null,
        breakdown: [],
        summary: "this host has no vulnerability store",
      }),
    };
  const { head, acceptedChanges, ...result } = counted;

  return {
    basis: acceptedChanges === undefined ? { head } : { head, acceptedChanges },
    reading: LoopReading.cases.Count.make({
      ...result,
      breakdown: [...result.breakdown],
      summary: null,
    }),
  };
});

/** The reading for `loop`'s condition, with no fold behind it; null for `Checks`. */
export const readLoop = (graph: Constellation, loop: Loop, lead: LeadSession | undefined) =>
  ExitCondition.match(loop.until, {
    Command: ({ command }): Effect.Effect<LoopReading | null> =>
      checkCommand(graph, command, lead, unhooked(lead)).pipe(
        Effect.map((check) => (check.kind === "read" ? check.reading : null))
      ),
    Count: ({ of }): Effect.Effect<LoopReading | null> =>
      readCount(graph, of, loop.taskId).pipe(Effect.map(({ reading }) => reading)),
    Checks: (): Effect.Effect<LoopReading | null> => Effect.succeed(null),
  });
