import { Clock, Effect, type Scope } from "effect";
import { runMuseUsageJson } from "../availability/probe.ts";
import { musePlanLimits } from "../limits/muse.ts";
import type { PlanLimitReporter } from "../limits/PlanLimitReporter.ts";

const REFRESH_MS = 5 * 60_000;

const QUOTA_REFRESH_MS = 60_000;

const isQuotaError = (error: string) => {
  const marker = /\bAPI error 429\b/i.exec(error);

  return (
    marker !== null &&
    /\bSubscription quota exhausted\b/i.test(error.slice(marker.index + marker[0].length))
  );
};

/** One reader per driver: account-wide readings and quota retries are shared by its sessions. */
export const museLimitReader = (
  reporter: PlanLimitReporter["Service"],
  scope: Scope.Scope,
  run = runMuseUsageJson
) => {
  let lastRead = -Infinity;
  let lastQuota = -Infinity;
  let inFlight = 0;

  const refresh = Effect.fnUntraced(function* (path: string, atOpen: boolean, quota: boolean) {
    const now = yield* Clock.currentTimeMillis;
    // A pre-error read may be in flight with an allowance sampled before the denial.
    const force = quota && now - lastQuota >= QUOTA_REFRESH_MS;
    const normal = inFlight === 0 && (atOpen || now - lastRead >= REFRESH_MS);

    if (!force && !normal) return;

    if (quota) lastQuota = now;
    inFlight += 1;

    const read = run(path).pipe(
      Effect.tap(({ exitCode, stdout }) =>
        Effect.sync(() => {
          if (exitCode !== 0) return;
          const limits = musePlanLimits(stdout);

          if (limits.length > 0) reporter.report(limits);
        })
      ),
      Effect.ensuring(
        Effect.map(Clock.currentTimeMillis, (ended) => {
          lastRead = ended;
          inFlight -= 1;
        })
      )
    );

    yield* Effect.forkIn(read, scope, { startImmediately: true });
  });

  return {
    open: (path: string) => refresh(path, true, false),
    afterTurn: (path: string, error: string | null) =>
      refresh(path, false, error !== null && isQuotaError(error)),
  };
};
