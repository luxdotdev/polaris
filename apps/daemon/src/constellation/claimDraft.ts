/** What a worker's `claim` may leave out, worked out on the worker's Host (ENG-1234). */
import { type HostId, type SessionId, ToolCallReference, type TurnItem } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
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

// fx sets the background task id on collection, never on launch or an unfinished wait.
const finished = (item: CommandExecution, fx: boolean) =>
  (item.status === "completed" || item.status === "failed") &&
  (item.exitCode !== null || (fx && item.backgroundTaskId != null));

const matches = (match: ReceiptMatch, item: CommandExecution) =>
  "itemId" in match ? item.id === match.itemId : item.command.trim() === match.command.trim();

/** The newest finished command item in `sessionId` that `match` names, as a Verified reference. */
export const receiptItem = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  hostId: HostId,
  sessionId: SessionId,
  match: ReceiptMatch
) {
  const unreadable = (error: { readonly message: string }) =>
    refuse("E-STORE", error.message, "Retry the claim.");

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

  const found = turns
    .flatMap((turn) =>
      (items.get(turn.id) ?? []).flatMap((item) =>
        Predicate.isTagged(item, "CommandExecution") && matches(match, item)
          ? [{ turnId: turn.id, item }]
          : []
      )
    )
    .findLast(({ item }) => finished(item, fx));

  const named = "itemId" in match ? `item ${match.itemId}` : `\`${match.command}\``;

  if (found === undefined)
    return yield* refuse(
      "E-RECEIPT-UNKNOWN",
      `No finished command ${named} in your last ${RECEIPT_TURNS} Turns`,
      "Give the command exactly as you ran it, as { label, command }, or report it as { label, text }."
    );

  if (found.item.exitCode === null)
    return yield* refuse(
      "E-RECEIPT-UNKNOWN",
      `The newest run of ${named} finished without verifiable command evidence`,
      "Rerun the check and collect its result, or report it as { label, text }."
    );

  if (found.item.exitCode !== 0)
    return yield* refuse(
      "E-RECEIPT-FAILED",
      `The newest run of ${named} exited ${found.item.exitCode}`,
      "Run the check until it passes, or report the failure as { label, text, command, exitCode }."
    );

  return new ToolCallReference({ hostId, sessionId, turnId: found.turnId, itemId: found.item.id });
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
