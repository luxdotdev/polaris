import { rmSync } from "node:fs";
import { Option, Schema } from "effect";
import { RegistrationDifficulty } from "../identity/difficulty.ts";
import type { ProofOfWorkResume } from "../identity/proofOfWork.ts";
import {
  InstallationId,
  type InstallationIdentityPublic,
  type InstallationKeyPair,
  InstallationProofOfWork,
} from "../identity/wire.ts";
import { readPrivateFile, replacePrivateFile } from "./files.ts";
import { postRegistration, type TelemetryFetch } from "./http.ts";

const budgetMs = 120_000;

const cooldownMs = 24 * 60 * 60 * 1000;

/** How often a running solve saves its place, so a restart loses at most this much work. */
const checkpointMs = 10_000;

/** The first nonce not yet tried for one target; each target hashes its own preimage. */
const SolveProgress = Schema.Struct({
  difficultyBits: RegistrationDifficulty,
  nextNonce: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

/** A solved stronger proof, or when to try one again and from which nonce. */
export const Registration = Schema.Struct({
  installationId: InstallationId,
  pow: Schema.optionalKey(
    Schema.Struct({
      ...InstallationProofOfWork.fields,
      difficultyBits: RegistrationDifficulty,
    })
  ),
  retryAt: Schema.optionalKey(Schema.Int),
  progress: Schema.optionalKey(Schema.Array(SolveProgress)),
});

export type Registration = typeof Registration.Type;

/** Where raised registration work is kept: a Report queue, or `registrationWork`'s own file. */
export interface RegistrationStore {
  readonly read: (now: number) => { readonly registration?: Registration };
  readonly saveRegistration: (registration: Registration, now: number) => void;
}

const RegistrationJson = Schema.fromJsonString(Registration);

const decodeRegistration = Schema.decodeUnknownOption(RegistrationJson);

const encodeRegistration = Schema.encodeSync(RegistrationJson);

export interface RegistrationWork extends RegistrationStore {
  /** Runs one registration at a time, so two senders never solve for one Installation ID. */
  readonly exclusive: <A>(task: () => Promise<A>) => Promise<A>;
  readonly clear: () => void;
}

/** The registration work every sender of one Installation ID shares, in a private file. */
export const registrationWork = (path: string): RegistrationWork => {
  let running: Promise<void> = Promise.resolve();

  return {
    read: () => {
      const raw = readPrivateFile(path, 4_096);
      const saved = raw === undefined ? Option.none() : decodeRegistration(raw);

      return Option.isSome(saved) ? { registration: saved.value } : {};
    },
    saveRegistration: (registration) => replacePrivateFile(path, encodeRegistration(registration)),
    exclusive: (task) => {
      const result = running.then(task);
      running = result.then(
        () => {},
        () => {}
      );

      return result;
    },
    clear: () => rmSync(path, { force: true }),
  };
};

export interface QueuedRegistrationHooks {
  readonly solve?: (
    publicKeys: InstallationIdentityPublic["publicKeys"],
    difficultyBits: number,
    signal: AbortSignal,
    resume: ProofOfWorkResume
  ) => Promise<InstallationProofOfWork>;
  readonly schedule?: (fn: () => void, ms: number) => () => void;
  readonly monotonicNow?: () => number;
}

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const timer = setTimeout(fn, ms);

  return () => clearTimeout(timer);
};

export const queuedRegistration = (
  store: RegistrationStore,
  { installationId, publicKeys }: InstallationIdentityPublic,
  now: () => number,
  signal: AbortSignal,
  timeBudgetMs = budgetMs,
  hooks?: QueuedRegistrationHooks
) => {
  const { registration } = store.read(now());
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
      const others = (saved?.progress ?? []).filter((entry) => entry.difficultyBits !== bits);
      const from = saved?.progress?.find((entry) => entry.difficultyBits === bits)?.nextNonce ?? 0;
      let nextNonce = from;
      let checkpointAt = monotonicNow() + checkpointMs;

      const save = (retry: Pick<Registration, "retryAt">) => {
        const { pow } = saved ?? {};
        const progress = [...others, { difficultyBits: bits, nextNonce }];
        const kept = pow === undefined ? { installationId } : { installationId, pow };
        store.saveRegistration({ ...kept, ...retry, progress }, now());
      };

      // Runs only while the solve is live: withdrawn consent clears this file, and stays cleared.
      const onProgress = (next: number) => {
        nextNonce = next;

        if (monotonicNow() < checkpointAt) return;
        checkpointAt = monotonicNow() + checkpointMs;
        save({});
      };

      try {
        const combined = AbortSignal.any([signal, budget.signal]);
        const pow = await solve(publicKeys, bits, combined, { from, onProgress });

        if (monotonicNow() >= deadline) budget.abort();
        combined.throwIfAborted();
        store.saveRegistration({ installationId, pow }, now());

        return pow;
      } catch (error) {
        if (signal.aborted) return undefined;

        if (!budget.signal.aborted) throw error;
        save({ retryAt: now() + cooldownMs });

        return undefined;
      } finally {
        cancel();
      }
    },
  };
};

/** What a sender needs of its identity to register it. */
export interface RegisteringIdentity {
  readonly registered: (id: InstallationKeyPair["installationId"]) => boolean;
  readonly markRegistered: (id: InstallationKeyPair["installationId"]) => void;
  /** Shared by every sender of this identity; without it the sender passes its own `store`. */
  readonly registration?: RegistrationWork | undefined;
}

export interface RegisterOptions {
  readonly request: TelemetryFetch;
  readonly url: string;
  readonly now: () => number;
  readonly signal: AbortSignal;
  readonly store?: RegistrationStore;
}

export type RegisterOutcome =
  | { readonly outcome: "registered" | "stopped" }
  | { readonly outcome: "failed"; readonly retryAfterMs: number };

/** Registers `keys` unless they are, solving a raised proof within one shared time budget. */
export const registerInstallation = async (
  identity: RegisteringIdentity,
  keys: InstallationKeyPair,
  { request, url, now, signal, store = identity.registration }: RegisterOptions
): Promise<RegisterOutcome> => {
  const register = async (): Promise<RegisterOutcome> => {
    if (signal.aborted) return { outcome: "stopped" };

    if (identity.registered(keys.installationId)) return { outcome: "registered" };
    const work = store === undefined ? undefined : queuedRegistration(store, keys, now, signal);

    if (work?.deferred === true) return { outcome: "stopped" };
    const result = await postRegistration(request, url, keys, signal, now, work);

    if (signal.aborted) return { outcome: "stopped" };

    if (result.outcome === "accepted") {
      identity.markRegistered(keys.installationId);

      return { outcome: "registered" };
    }

    return {
      outcome: "failed",
      retryAfterMs: result.outcome === "retry" ? result.retryAfterMs : cooldownMs,
    };
  };

  if (identity.registered(keys.installationId)) return { outcome: "registered" };

  return identity.registration === undefined
    ? register()
    : identity.registration.exclusive(register);
};
