import type { AttemptId, Turn } from "@polaris/protocol";

export type TurnOwner =
  | { readonly kind: "attempt"; readonly attemptId: AttemptId }
  | { readonly kind: "ambiguous-legacy" }
  | { readonly kind: "session" };

/** The TurnStarted stamp is authoritative; role changes never reinterpret an existing Turn. */
export const resolveTurnOwner = ({ workerAttemptId }: Pick<Turn, "workerAttemptId">): TurnOwner => {
  if (workerAttemptId === undefined) return { kind: "ambiguous-legacy" };

  if (workerAttemptId === null) return { kind: "session" };

  return { kind: "attempt", attemptId: workerAttemptId };
};
