/**
 * Reads a Loop's exit condition after a Round (ADR 0122). A command is the Workspace's own code:
 * it runs only where the user trusts the Workspace and the Lead may run commands unasked.
 */
import {
  type Constellation,
  type CountSource,
  ExitCondition,
  type Loop,
  LoopReading,
  type PermissionMode,
  SEVERITY_RANK,
  type Severity,
} from "@polaris/protocol";
import { Context, Effect } from "effect";
import { runLoopCommand } from "./process.ts";
import { summarize } from "./summary.ts";

export const LOOP_CHECK_TIMEOUT_MS = 10 * 60_000;

/**
 * The Lead's permission modes a Loop's command runs under: the user's rule (README, Loops).
 * It runs outside the Harness's sandbox and its command review, `auto` included.
 */
const UNASKED: ReadonlySet<PermissionMode> = new Set(["auto", "full-access"]);

export interface CountReading {
  readonly count: number;
  readonly breakdown: ReadonlyArray<{ readonly severity: Severity; readonly count: number }>;
}

const SEVERITIES: ReadonlyArray<Severity> = ["critical", "high", "medium", "low"];

/** Open Vulnerabilities at or above the source's Severity, with how many at each. */
export const countOpen = (
  vulnerabilities: ReadonlyArray<{ readonly severity: Severity; readonly status: string }>,
  of: CountSource
): CountReading => {
  const open = vulnerabilities.filter(
    (v) => v.status === "open" && SEVERITY_RANK[v.severity] <= SEVERITY_RANK[of.severity]
  );

  return {
    count: open.length,
    breakdown: SEVERITIES.flatMap((severity) =>
      SEVERITY_RANK[severity] <= SEVERITY_RANK[of.severity]
        ? [{ severity, count: open.filter((v) => v.severity === severity).length }]
        : []
    ),
  };
};

export interface LoopCheckService {
  /** Whether the user trusts the Workspace on this Host; any doubt is no. */
  readonly trusted: (graph: Constellation) => Effect.Effect<boolean>;
  /** The Loop's checkout: where the lead branch is checked out. A string failure says why not. */
  readonly checkout: (graph: Constellation, leadPath: string) => Effect.Effect<string, string>;
  /** The count, or null when this Daemon has no source for it. */
  readonly count: (graph: Constellation, of: CountSource) => Effect.Effect<CountReading | null>;
  readonly timeoutMs: number;
}

/** What a check reads the Host through; without the composed layer no command ever runs. */
export class LoopChecks extends Context.Reference<LoopCheckService>(
  "polaris/daemon/constellation/LoopChecks",
  {
    defaultValue: () => ({
      trusted: () => Effect.succeed(false),
      checkout: () => Effect.fail("the Loop's checkout is unavailable"),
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

const readCommand = Effect.fnUntraced(function* (
  graph: Constellation,
  command: string,
  lead: LeadSession | undefined
) {
  const checks = yield* LoopChecks;

  if (lead === undefined) return notRun(command, "the lead's session is unavailable");

  if (!UNASKED.has(lead.permissionMode))
    return notRun(
      command,
      `the lead's permission mode is ${lead.permissionMode}; it runs in auto or full-access`
    );

  if (!(yield* checks.trusted(graph)))
    return notRun(command, "the workspace is not trusted on this host");

  const cwd = yield* checks.checkout(graph, lead.cwd).pipe(
    Effect.match({
      onFailure: (reason) => ({ path: null, reason }),
      onSuccess: (path) => ({ path, reason: "" }),
    })
  );

  if (cwd.path === null) return notRun(command, cwd.reason);

  const ran = yield* runLoopCommand({ command, cwd: cwd.path, timeoutMs: checks.timeoutMs });

  if (ran.exitCode === null) return notRun(command, ran.reason ?? "it did not finish");

  return LoopReading.cases.Command.make({
    command,
    exitCode: ran.exitCode,
    ...summarize(ran.output, ran.exitCode),
  });
});

const readCount = Effect.fnUntraced(function* (graph: Constellation, of: CountSource) {
  const counted = yield* (yield* LoopChecks).count(graph, of);

  return counted === null
    ? LoopReading.cases.Count.make({
        count: null,
        breakdown: [],
        summary: "this host has no vulnerability store",
      })
    : LoopReading.cases.Count.make({
        ...counted,
        breakdown: [...counted.breakdown],
        summary: null,
      });
});

/** The reading for `loop`'s condition; null for `Checks`, which the decider reads from the fold. */
export const readLoop = (graph: Constellation, loop: Loop, lead: LeadSession | undefined) =>
  ExitCondition.match(loop.until, {
    Command: ({ command }): Effect.Effect<LoopReading | null> => readCommand(graph, command, lead),
    Count: ({ of }): Effect.Effect<LoopReading | null> => readCount(graph, of),
    Checks: (): Effect.Effect<LoopReading | null> => Effect.succeed(null),
  });
