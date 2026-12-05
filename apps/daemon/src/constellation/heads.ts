import {
  Claim,
  ConstellationCommand,
  ReviewAction,
  type Attempt,
  type ConstellationRejected,
  type HostId,
} from "@polaris/protocol";
import { Effect, Predicate, Struct } from "effect";
import { gitText, runGitRaw } from "../git/git.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import type { ReadModel } from "../store/model.ts";
import { finding, refusal } from "./decision.ts";

/** git abbreviates to at least 4 hex digits; a full SHA-1 or SHA-256 name needs no lookup. */
const isShortSha = (value: string) =>
  /^[0-9a-f]{4,63}$/i.test(value) && value.length !== 40 && value.length !== 64;

const decoder = new TextDecoder();

/** Every commit in the repository at `cwd` whose name starts with `prefix`. */
export const commitsWithPrefix = async (
  cwd: string,
  prefix: string
): Promise<ReadonlyArray<string>> => {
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

/** What a short head names: one commit, several, or nothing git knows (left as given). */
export type HeadResolution =
  | { readonly head: string }
  | { readonly ambiguous: ReadonlyArray<string> };

/** Expands an unambiguous short SHA to its commit; anything else is returned as given. */
export const resolveHead = async (cwd: string, value: string): Promise<HeadResolution> => {
  if (!isShortSha(value)) return { head: value };
  const commits = await commitsWithPrefix(cwd, value).catch((): ReadonlyArray<string> => []);

  if (commits.length > 1) return { ambiguous: commits };

  return { head: commits[0] ?? value };
};

const ambiguous = (
  record: ConstellationRecord | undefined,
  field: string,
  value: string,
  candidates: ReadonlyArray<string>
) =>
  refusal(record, [
    finding(
      "E-HEAD-AMBIGUOUS",
      `${field} ${value} matches ${candidates.length} commits: ${candidates.join(", ")}`,
      `Use a longer prefix or the full SHA (git rev-parse HEAD).`
    ),
  ]);

/** A WorkerClaim with its short head expanded in the worker's worktree. */
export const resolveClaimHead = Effect.fnUntraced(function* (
  worktree: string,
  command: Extract<ConstellationCommand, { _tag: "WorkerClaim" }>,
  record?: ConstellationRecord
): Effect.fn.Return<typeof command, ConstellationRejected> {
  const resolved = yield* Effect.promise(() => resolveHead(worktree, command.claim.head));

  if ("ambiguous" in resolved)
    return yield* ambiguous(record, "head", command.claim.head, resolved.ambiguous);

  if (resolved.head === command.claim.head) return command;

  return ConstellationCommand.cases.WorkerClaim.make({
    ...command,
    claim: Claim.make(Struct.assign(command.claim, { head: resolved.head })),
  });
});

/** An Accept's mergedHead, expanded when it is a prefix of the Claim's head it must equal. */
const acceptedHead = (attempt: Attempt | undefined, mergedHead: string) => {
  const head = attempt?.claim?.head;

  return head !== undefined && isShortSha(mergedHead) && head.startsWith(mergedHead.toLowerCase())
    ? head
    : mergedHead;
};

/**
 * Expands short SHAs before a command is decided: a local worker's claimed head in its worktree,
 * an Accept's mergedHead against the Claim. A remote worker's Host expands its own Claim.
 */
export const resolveHeads = Effect.fnUntraced(function* (
  model: ReadModel,
  hostId: HostId,
  input: ConstellationCommand
): Effect.fn.Return<ConstellationCommand, ConstellationRejected> {
  const record = model.constellations.get(input.constellationId);

  if (record === undefined || !("attemptId" in input)) return input;
  const attempt = record.graph.attempts.find((a) => a.id === input.attemptId);

  if (Predicate.isTagged(input, "WorkerClaim"))
    return attempt?.hostId === hostId
      ? yield* resolveClaimHead(attempt.worktree, input, record)
      : input;

  if (!Predicate.isTagged(input, "Review") || !Predicate.isTagged(input.action, "Accept"))
    return input;
  const mergedHead = acceptedHead(attempt, input.action.mergedHead);

  if (mergedHead === input.action.mergedHead) return input;

  return ConstellationCommand.cases.Review.make({
    ...input,
    action: ReviewAction.cases.Accept.make({ ...input.action, mergedHead }),
  });
});
