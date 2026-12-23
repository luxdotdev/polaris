/** What a worker's `claim` may leave out, worked out on the worker's Host (ENG-1234). */
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  type Attempt,
  CheckReceipt,
  type HostId,
  type SessionId,
  shellScript,
  ToolCallReference,
  type TurnItem,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { isWithin } from "../files/fs.ts";
import { gitText } from "../git/git.ts";
import type { EventStore } from "../store/EventStore.ts";
import { finding, refusal } from "./decision.ts";

type CommandExecution = Extract<TurnItem, { _tag: "CommandExecution" }>;

/** A receipt named by the command as it ran, or by its item id. */
export type ReceiptMatch = { readonly command: string } | { readonly itemId: string };

/** How many of the session's latest Turns a receipt is looked up in. */
export const RECEIPT_TURNS = 50;

const refuse = (code: string, message: string, fix: string) =>
  refusal(undefined, [finding(code, message, fix)]);

/** The identity an Attempt's command reference must carry on either Host. */
export const receiptBelongsTo = (
  ref: Pick<ToolCallReference, "hostId" | "sessionId">,
  attempt: Pick<Attempt, "hostId" | "sessionId">
) => ref.hostId === attempt.hostId && ref.sessionId === attempt.sessionId;

export const foreignReceipt = () =>
  finding(
    "E-RECEIPT-UNKNOWN",
    "A Verified Claim receipt must name a command from this Attempt's own Agent Session and Host",
    "Run the check in this Attempt's worktree and use { label, command }, or report it as { label, text }."
  );

const terminal = (item: CommandExecution) =>
  item.status === "completed" || item.status === "failed";

// An old fx terminal item without a marker is ambiguous: don't fall back to an earlier pass.
const finished = (item: CommandExecution, fx: boolean) =>
  terminal(item) &&
  (item.processFinished ?? (fx || item.exitCode !== null || item.backgroundTaskId == null));

/**
 * A worker names a command as it sent it. Harnesses record some differently: Claude Code drops a
 * `cd … &&` (`sentCommand` keeps it), and Codex wraps the command in its shell.
 */
const ranAs = (item: CommandExecution, command: string) =>
  item.command.trim() === command ||
  item.sentCommand?.trim() === command ||
  shellScript(item.command)?.trim() === command;

const matches = (match: ReceiptMatch, item: CommandExecution) =>
  "itemId" in match ? item.id === match.itemId : ranAs(item, match.command.trim());

const unreadable = (error: { readonly message: string }) =>
  refuse("E-STORE", error.message, "Retry the claim.");

const canonical = (path: string) =>
  isAbsolute(path) ? realpath(path).catch(() => null) : Promise.resolve(null);

const inWorktree = async (root: string, item: CommandExecution) => {
  const cwd = await canonical(item.cwd);

  return cwd !== null && isWithin(root, cwd);
};

const requirePass = (item: CommandExecution, named: string) => {
  if (item.exitCode === null)
    return refuse(
      "E-RECEIPT-UNKNOWN",
      `The newest run of ${named} finished without verifiable command evidence`,
      "Rerun the check and collect its result, or report it as { label, text }."
    );

  if (item.exitCode !== 0)
    return refuse(
      "E-RECEIPT-FAILED",
      `The newest run of ${named} exited ${item.exitCode}`,
      "Run the check until it passes, or report the failure as { label, text, command, exitCode }."
    );

  if (item.status !== "completed")
    return refuse(
      "E-RECEIPT-UNKNOWN",
      `The run of ${named} was not recorded as a success`,
      "Reference a successful run, or report this one as { label, text }."
    );

  return Effect.void;
};

const select = Effect.fnUntraced(function* (
  candidates: ReadonlyArray<{ turnId: ToolCallReference["turnId"]; item: CommandExecution }>,
  worktree: string
) {
  if (candidates.length === 0) return undefined;
  const root = yield* Effect.promise(() => canonical(worktree));

  if (root === null) return undefined;

  for (const candidate of candidates.toReversed())
    if (yield* Effect.promise(() => inWorktree(root, candidate.item))) return candidate;

  return undefined;
});

/** The newest finished matching command in the Attempt's own Agent Session and worktree. */
export const receiptItem = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  hostId: HostId,
  sessionId: SessionId,
  match: ReceiptMatch,
  worktree: string
) {
  const model = yield* store.model;

  const turns = yield* Effect.mapError(
    store.readTurns({ sessionId, beforeIndex: null, limit: RECEIPT_TURNS }),
    unreadable
  );

  const items = yield* Effect.mapError(
    store.readTurnItems({ turnIds: turns.map((t) => t.id), upTo: model.sequence }),
    unreadable
  );

  const fx = model.sessions.get(sessionId)?.session.harness === "fx";

  const candidates = turns.flatMap((turn) =>
    (items.get(turn.id) ?? []).flatMap((item) =>
      Predicate.isTagged(item, "CommandExecution") &&
      item.origin !== "user" &&
      matches(match, item) &&
      finished(item, fx)
        ? [{ turnId: turn.id, item }]
        : []
    )
  );

  const found = yield* select(candidates, worktree);
  const named = "itemId" in match ? `item ${match.itemId}` : `\`${match.command}\``;

  if (found === undefined)
    return yield* refuse(
      "E-RECEIPT-UNKNOWN",
      `No finished command ${named} in this Attempt's worktree in your last ${RECEIPT_TURNS} Turns`,
      "Run the check in this Attempt's worktree and give the command exactly as you ran it, or report it as { label, text }."
    );

  yield* requirePass(found.item, named);

  return new ToolCallReference({ hostId, sessionId, turnId: found.turnId, itemId: found.item.id });
});

/** Resolve explicit Worker Claim references on the worker's Host, before committing or relaying. */
export const workerClaimChecks = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  attempt: Attempt,
  receipts: ReadonlyArray<CheckReceipt>
) {
  const verified = receipts.filter(CheckReceipt.guards.Verified);

  if (verified.length === 0) return [];

  if (verified.some(({ item }) => !receiptBelongsTo(item, attempt)))
    return yield* refusal(undefined, [foreignReceipt()]);

  const model = yield* store.model;
  const fx = model.sessions.get(attempt.sessionId)?.session.harness === "fx";
  const root = yield* Effect.promise(() => canonical(attempt.worktree));

  return yield* Effect.forEach(verified, ({ item: ref }) =>
    Effect.gen(function* () {
      const turn = yield* Effect.mapError(store.readTurn(ref), unreadable);

      const items =
        turn === null
          ? undefined
          : yield* Effect.mapError(
              store.readTurnItems({ turnIds: [turn.id], upTo: model.sequence }),
              unreadable
            );

      const item = items?.get(ref.turnId)?.find((entry) => entry.id === ref.itemId);

      if (
        !Predicate.isTagged(item, "CommandExecution") ||
        item.origin === "user" ||
        item.command.trim() === "" ||
        !finished(item, fx) ||
        root === null ||
        !(yield* Effect.promise(() => inWorktree(root, item)))
      )
        return yield* refuse(
          "E-RECEIPT-UNKNOWN",
          `Receipt ${ref.itemId} is not a finished command from this Attempt's worktree`,
          "Run the check in this Attempt's worktree and use { label, command }, or report it as { label, text }."
        );

      yield* requirePass(item, `item ${ref.itemId}`);

      return { reference: ref, item };
    })
  );
});

/** The commits on `head` that `base` lacks, oldest first, as `<short sha> <subject>`. */
export const claimCommits = (worktree: string, base: string, head: string) =>
  Effect.tryPromise(() =>
    gitText(worktree, ["log", "--reverse", "--format=%h %s", `${base}..${head}`])
  ).pipe(
    Effect.map((text) => text.split("\n").filter((line) => line.trim() !== "")),
    Effect.mapError(() =>
      refusal(undefined, [
        finding(
          "E-CLAIM-COMMITS",
          `Could not list ${base}..${head} in ${worktree}`,
          "Pass commits yourself, or claim a head your worktree holds."
        ),
      ])
    )
  );
