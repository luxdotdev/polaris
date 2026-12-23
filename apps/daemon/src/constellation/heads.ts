import {
  Claim,
  ConstellationCommand,
  ReviewAction,
  type ConstellationRejected,
  type HostId,
} from "@polaris/protocol";
import { Context, type Duration, Effect, Predicate, Struct } from "effect";
import { gitText, runGitRaw } from "../git/git.ts";
import { interruptibleGit } from "../git/interrupt.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import type { ReadModel } from "../store/model.ts";
import { finding, refusal } from "./decision.ts";

/** How long a short head's lookup may hold the review fence or the outbox before it is refused. */
export const HEAD_LOOKUP_DEADLINE: Duration.Input = "5 seconds";

/** git abbreviates to at least 4 hex digits; a full SHA-1 or SHA-256 name needs no lookup. */
const isShortSha = (value: string) =>
  /^[0-9a-f]{4,63}$/i.test(value) && value.length !== 40 && value.length !== 64;

/** Whether `head` is the commit a short `value` names, as an earlier lookup resolved it. */
const expands = (head: string | undefined, value: string): head is string =>
  head !== undefined && isShortSha(value) && head.startsWith(value.toLowerCase());

const decoder = new TextDecoder();

/** Every commit in the repository at `cwd` whose name starts with `prefix`. */
const commitsWithPrefix = async (cwd: string, prefix: string): Promise<ReadonlyArray<string>> => {
  const listed = await runGitRaw(cwd, ["rev-parse", `--disambiguate=${prefix.toLowerCase()}`]);
  const objects = decoder.decode(listed.stdout).split("\n").filter(Boolean);

  if (listed.code !== 0 || objects.length === 0) return [];

  const types = await gitText(cwd, ["cat-file", "--batch-check=%(objecttype) %(objectname)"], {
    stdin: `${objects.join("\n")}\n`,
  });

  return types.split("\n").flatMap((line) => {
    const [type, name] = line.split(" ");

    return type === "commit" && name !== undefined ? [name] : [];
  });
};

export class HeadLookup extends Context.Reference<
  (cwd: string, prefix: string, signal: AbortSignal) => Promise<ReadonlyArray<string>>
>("polaris/constellation/HeadLookup", { defaultValue: () => commitsWithPrefix }) {}

/** What a short head names: one commit, several, nothing git knows (left as given), or no answer in time. */
export type HeadResolution =
  | { readonly head: string }
  | { readonly ambiguous: ReadonlyArray<string> }
  | { readonly timedOut: true };

/**
 * Expands an unambiguous short SHA to its commit; anything else is returned as given. The lookup
 * is interruptible: past `deadline` its git is killed and the answer is `timedOut`.
 */
export const resolveHead = (
  cwd: string,
  value: string,
  deadline: Duration.Input = HEAD_LOOKUP_DEADLINE
): Effect.Effect<HeadResolution> => {
  if (!isShortSha(value)) return Effect.succeed({ head: value });

  return Effect.gen(function* () {
    const lookup = yield* HeadLookup;

    return yield* interruptibleGit({
      try: (signal) => lookup(cwd, value, signal),
      catch: () => "unreadable" as const,
    }).pipe(
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
      Effect.map((commits): HeadResolution =>
        commits.length > 1 ? { ambiguous: commits } : { head: commits[0] ?? value }
      ),
      Effect.timeoutOrElse({
        duration: deadline,
        orElse: () => Effect.succeed({ timedOut: true } as const),
      })
    );
  });
};

const refused = (
  record: ConstellationRecord | undefined,
  value: string,
  resolved: Exclude<HeadResolution, { readonly head: string }>
) =>
  refusal(record, [
    "ambiguous" in resolved
      ? finding(
          "E-HEAD-AMBIGUOUS",
          `head ${value} matches ${resolved.ambiguous.length} commits: ${resolved.ambiguous.join(", ")}`,
          "Use a longer prefix or the full SHA (git rev-parse HEAD)."
        )
      : finding(
          "E-HEAD-TIMEOUT",
          `Looking up head ${value} in the worker's repository did not finish in time`,
          "Claim with the full SHA from git rev-parse HEAD; it needs no lookup."
        ),
  ]);

const withHead = (command: Extract<ConstellationCommand, { _tag: "WorkerClaim" }>, head: string) =>
  head === command.claim.head
    ? command
    : ConstellationCommand.cases.WorkerClaim.make({
        ...command,
        claim: Claim.make(Struct.assign(command.claim, { head })),
      });

/** A WorkerClaim with its short head expanded in the worker's worktree. */
export const resolveClaimHead = Effect.fnUntraced(function* (
  worktree: string,
  command: Extract<ConstellationCommand, { _tag: "WorkerClaim" }>,
  record?: ConstellationRecord,
  deadline: Duration.Input = HEAD_LOOKUP_DEADLINE
): Effect.fn.Return<typeof command, ConstellationRejected> {
  const resolved = yield* resolveHead(worktree, command.claim.head, deadline);

  if (!("head" in resolved)) return yield* refused(record, command.claim.head, resolved);

  return withHead(command, resolved.head);
});

/**
 * A retried worker request as it was stored: a WorkerClaim whose short head the stored one
 * expands takes the stored head, so the retry matches without asking git again.
 */
export const asStored = (stored: ConstellationCommand, given: ConstellationCommand) =>
  Predicate.isTagged(stored, "WorkerClaim") &&
  Predicate.isTagged(given, "WorkerClaim") &&
  expands(stored.claim.head, given.claim.head)
    ? withHead(given, stored.claim.head)
    : given;

/**
 * Expands short SHAs before a command is decided: a local worker's claimed head in its worktree
 * (or as its recorded Claim already has it), an Accept's mergedHead against the Claim. A remote
 * worker's Host expands its own Claim.
 */
export const resolveHeads = Effect.fnUntraced(function* (
  model: ReadModel,
  hostId: HostId,
  input: ConstellationCommand
): Effect.fn.Return<ConstellationCommand, ConstellationRejected> {
  const record = model.constellations.get(input.constellationId);

  if (record === undefined || !("attemptId" in input)) return input;
  const attempt = record.graph.attempts.find((a) => a.id === input.attemptId);
  const claimed = attempt?.claim?.head;

  if (Predicate.isTagged(input, "WorkerClaim")) {
    if (expands(claimed, input.claim.head)) return withHead(input, claimed);

    return attempt?.hostId === hostId
      ? yield* resolveClaimHead(attempt.worktree, input, record)
      : input;
  }

  if (
    !Predicate.isTagged(input, "Review") ||
    !Predicate.isTagged(input.action, "Accept") ||
    !expands(claimed, input.action.mergedHead)
  )
    return input;

  return ConstellationCommand.cases.Review.make({
    ...input,
    action: ReviewAction.cases.Accept.make({ ...input.action, mergedHead: claimed }),
  });
});
