import type { InstallationIdentityPublic } from "../identity/wire.ts";
import type { reportQueue } from "./queue.ts";

const budgetMs = 120_000;

const cooldownMs = 24 * 60 * 60 * 1000;

export const queuedRegistration = (
  queue: ReturnType<typeof reportQueue>,
  { installationId, publicKeys }: InstallationIdentityPublic,
  now: () => number,
  signal: AbortSignal,
  timeBudgetMs = budgetMs
) => {
  const registration = queue.read(now()).registration;
  const saved = registration?.installationId === installationId ? registration : undefined;

  return {
    savedProof: saved?.pow,
    deferred: (saved?.retryAt ?? 0) > now(),
    solve: async (bits: number) => {
      const { solveRegistrationProof } = await import("../identity/installation.ts");
      const budget = new AbortController();
      const deadline = performance.now() + timeBudgetMs;
      const timer = setTimeout(() => budget.abort(), timeBudgetMs);

      try {
        const combined = AbortSignal.any([signal, budget.signal]);
        const pow = await solveRegistrationProof(publicKeys, bits, combined);

        if (performance.now() >= deadline) budget.abort();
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
        clearTimeout(timer);
      }
    },
  };
};
