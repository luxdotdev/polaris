import type { InstallationIdentityPublic, InstallationProofOfWork } from "../identity/wire.ts";
import type { reportQueue } from "./queue.ts";

const budgetMs = 120_000;

const cooldownMs = 24 * 60 * 60 * 1000;

export interface QueuedRegistrationHooks {
  readonly solve?: (
    publicKeys: InstallationIdentityPublic["publicKeys"],
    difficultyBits: number,
    signal: AbortSignal
  ) => Promise<InstallationProofOfWork>;
  readonly schedule?: (fn: () => void, ms: number) => () => void;
  readonly monotonicNow?: () => number;
}

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms);

  return () => clearTimeout(timer);
};

export const queuedRegistration = (
  queue: ReturnType<typeof reportQueue>,
  { installationId, publicKeys }: InstallationIdentityPublic,
  now: () => number,
  signal: AbortSignal,
  timeBudgetMs = budgetMs,
  hooks?: QueuedRegistrationHooks
) => {
  const registration = queue.read(now()).registration;
  const saved = registration?.installationId === installationId ? registration : undefined;
  const schedule = hooks?.schedule ?? defaultSchedule;
  const monotonicNow = hooks?.monotonicNow ?? (() => performance.now());

  return {
    savedProof: saved?.pow,
    deferred: (saved?.retryAt ?? 0) > now(),
    solve: async (bits: number) => {
      const solve =
        hooks?.solve ?? (await import("../identity/installation.ts")).solveRegistrationProof;

      const budget = new AbortController();
      const deadline = monotonicNow() + timeBudgetMs;
      const cancel = schedule(() => budget.abort(), timeBudgetMs);

      try {
        const combined = AbortSignal.any([signal, budget.signal]);
        const pow = await solve(publicKeys, bits, combined);

        if (monotonicNow() >= deadline) budget.abort();
        combined.throwIfAborted();
        queue.saveRegistration({ installationId, pow }, now());

        return pow;
      } catch (error) {
        if (signal.aborted) return undefined;

        if (!budget.signal.aborted) throw error;
        const time = now();
        queue.saveRegistration({ ...saved, installationId, retryAt: time + cooldownMs }, time);

        return undefined;
      } finally {
        cancel();
      }
    },
  };
};
