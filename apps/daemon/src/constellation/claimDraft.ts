/** What a worker's `claim` may leave out, worked out on the worker's Host (ENG-1234). */
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  type Attempt,
  CheckReceipt,
  type HarnessKind,
  type HostId,
  shellScript,
  ToolCallReference,
  type Turn,
  type TurnId,
  type TurnItem,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { isWithin } from "../files/fs.ts";
import { gitText } from "../git/git.ts";
import { shellQuote } from "../git/safeConfig/settings.ts";
import type { EventStore } from "../store/EventStore.ts";
import { commandDirectories, sentText } from "../engine/commandDirectories.ts";
import type { RecordedCheck } from "../engine/constellation.inputs.ts";
import { frameInline } from "./delivery/framing.ts";
import { finding, refusal } from "./decision.ts";
import { checkedAgainst, ranWords, recordedReceipt, treeOf } from "./receipts/code.ts";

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

/** Claude Code says the same of a call the user refused and of one stopped as it ran. */
const mayHaveRun = (item: CommandExecution, harness: HarnessKind | undefined) =>
  item.status !== "declined" || harness === "claude";

const matches = (match: ReceiptMatch, item: CommandExecution) =>
  "itemId" in match ? item.id === match.itemId : ranAs(item, match.command.trim());

const unreadable = (error: { readonly message: string }) =>
  refuse("E-STORE", error.message, "Retry the claim.");

const canonical = (path: string) =>
  isAbsolute(path) ? realpath(path).catch(() => null) : Promise.resolve(null);

/** Whether a command's text keeps it in `cwd`, as far as it can be read. */
const staysIn = (cwd: string, item: CommandExecution) => {
  try {
    const directories = commandDirectories(sentText(item), cwd);

    return directories !== null && directories.every((directory) => directory === cwd);
  } catch {
    // Nested past the stack.
    return false;
  }
};

/** Where a command ran, as the Daemon recorded it; an older item's start is resolved now. */
const placeOf = async (root: string, item: CommandExecution) => {
  const ranIn = item.ranIn ?? item.ranOn?.root;

  // A command that first changes to a full path says where it ran, wherever it started.
  if (ranIn !== undefined && isWithin(root, ranIn)) return "inside";
  const cwd = item.realCwd === undefined ? await canonical(item.cwd) : item.realCwd;

  if (cwd !== null && isWithin(root, cwd)) return "inside";

  if (ranIn !== undefined) return "outside";

  // It started elsewhere: where a `cd` in it led then wasn't recorded, so it may be the worktree.
  return cwd !== null && staysIn(cwd, item) ? "outside" : "unknown";
};

/** For a command that can't be placed (ADR 0011), and how one still counts. */
const unplaced = (named: string, worktree: string) =>
  refuse(
    "E-RECEIPT-UNKNOWN",
    `Polaris can't tell which directory ${named} ran in`,
    `Rerun it as one command starting with \`cd ${shellQuote(worktree)} && \`, or report it as { label, text }.`
  );

/** A Turn of this Attempt, not of an earlier one in the same session (V-93). */
const ofAttempt = (turn: Turn, attempt: Pick<Attempt, "id" | "startedAt">) =>
  turn.workerAttemptId == null
    ? Date.parse(turn.startedAt) >= Date.parse(attempt.startedAt)
    : turn.workerAttemptId === attempt.id;

/** A newer run without a result may be failing, so it stands in for the older ones. */
const requireFinished = (item: CommandExecution, named: string, fx: boolean) => {
  if (finished(item, fx)) return Effect.void;

  return item.status === "declined"
    ? refuse(
        "E-RECEIPT-UNKNOWN",
        `The newest run of ${named} was declined or stopped`,
        "Rerun the check, or report it as { label, text }."
      )
    : refuse(
        "E-RECEIPT-UNKNOWN",
        `The newest run of ${named} has no recorded end: it may still be running`,
        "Wait for it and collect its result, or rerun the check in the foreground; or report it as { label, text }."
      );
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

  // A newer run that can't be placed may be the one that failed, so it is never passed over.
  for (const candidate of candidates.toReversed()) {
    const place = yield* Effect.promise(() => placeOf(root, candidate.item));

    if (place !== "outside") return { ...candidate, place };
  }

  return undefined;
});

/** The newest matching command of the Attempt in its own Agent Session and worktree, if it passed. */
export const receiptItem = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  hostId: HostId,
  match: ReceiptMatch,
  attempt: Pick<Attempt, "id" | "sessionId" | "worktree" | "startedAt">
) {
  const { sessionId, worktree } = attempt;

  // Copied before the log is read: a run that ends in between is then in one of them, or in both.
  const flight = yield* Effect.map(store.inFlight(sessionId), (live) =>
    live === null ? null : { turnId: live.turnId, items: [...live.items.values()] }
  );

  const model = yield* store.model;

  const recent = yield* Effect.mapError(
    store.readTurns({ sessionId, beforeIndex: null, limit: RECEIPT_TURNS }),
    unreadable
  );

  const turns = recent.filter((turn) => ofAttempt(turn, attempt));

  const items = yield* Effect.mapError(
    store.readTurnItems({ turnIds: turns.map((t) => t.id), upTo: model.sequence }),
    unreadable
  );

  const harness = model.sessions.get(sessionId)?.session.harness;

  // What still runs is newer than whatever its Turn has completed.
  const itemsOf = (turnId: TurnId) => {
    const ended = items.get(turnId) ?? [];
    const running = flight?.turnId === turnId ? flight.items : [];

    return [...ended, ...running.filter(({ id }) => !ended.some((item) => item.id === id))];
  };

  const candidates = turns.flatMap((turn) =>
    itemsOf(turn.id).flatMap((item) =>
      Predicate.isTagged(item, "CommandExecution") &&
      item.origin !== "user" &&
      matches(match, item) &&
      mayHaveRun(item, harness)
        ? [{ turnId: turn.id, item }]
        : []
    )
  );

  const found = yield* select(candidates, worktree);
  const named = "itemId" in match ? `item ${match.itemId}` : `\`${match.command}\``;

  if (found === undefined)
    return yield* refuse(
      "E-RECEIPT-UNKNOWN",
      `No command ${named} of this Attempt in its worktree in your last ${RECEIPT_TURNS} Turns`,
      "Run the check in this Attempt's worktree and give the command exactly as you ran it, or report it as { label, text }."
    );

  yield* requireFinished(found.item, named, harness === "fx");

  if (found.place === "unknown") return yield* unplaced(named, worktree);

  yield* requirePass(found.item, named);

  return new ToolCallReference({ hostId, sessionId, turnId: found.turnId, itemId: found.item.id });
});

const notInWorktree = ({ itemId }: Pick<ToolCallReference, "itemId">) =>
  refuse(
    "E-RECEIPT-UNKNOWN",
    `Receipt ${itemId} is not a finished command of this Attempt in its worktree`,
    "Run the check in this Attempt's worktree and use { label, command }, or report it as { label, text }."
  );

/**
 * Resolve explicit Worker Claim references on the worker's Host, before committing or relaying, each
 * with whether it ran on the code of `head`. One that ran on other code is kept, never refused.
 */
export const workerClaimChecks = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  attempt: Attempt,
  receipts: ReadonlyArray<CheckReceipt>,
  head: string
) {
  const verified = receipts.filter(CheckReceipt.guards.Verified);

  if (verified.length === 0) return [];

  if (verified.some(({ item }) => !receiptBelongsTo(item, attempt)))
    return yield* refusal(undefined, [foreignReceipt()]);

  const model = yield* store.model;
  const fx = model.sessions.get(attempt.sessionId)?.session.harness === "fx";
  const root = yield* Effect.promise(() => canonical(attempt.worktree));
  const claimed = yield* Effect.promise(() => treeOf(attempt.worktree, head));
  const reviewed = { claimed, merged: null, checkouts: root === null ? [] : [root] };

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
        turn === null ||
        !ofAttempt(turn, attempt) ||
        !Predicate.isTagged(item, "CommandExecution") ||
        item.origin === "user" ||
        item.command.trim() === "" ||
        !finished(item, fx) ||
        root === null
      )
        return yield* notInWorktree(ref);

      const place = yield* Effect.promise(() => placeOf(root, item));

      if (place === "unknown") return yield* unplaced(`item ${ref.itemId}`, attempt.worktree);

      if (place === "outside") return yield* notInWorktree(ref);

      yield* requirePass(item, `item ${ref.itemId}`);

      return checkedAgainst({ reference: ref, item }, reviewed);
    })
  );
});

export const sameCommand = (a: ToolCallReference, b: ToolCallReference) =>
  a.hostId === b.hostId &&
  a.sessionId === b.sessionId &&
  a.turnId === b.turnId &&
  a.itemId === b.itemId;

/** The recorded command a receipt names, whether or not it verified anything. */
export const recordedItem = (receipt: CheckReceipt) =>
  CheckReceipt.guards.Verified(receipt) ? receipt.item : receipt.ran?.item;

/** Whether two receipts name the same recorded command. */
const sameCheck = (a: CheckReceipt, b: CheckReceipt) => {
  const [x, y] = [recordedItem(a), recordedItem(b)];

  return x !== undefined && y !== undefined && sameCommand(x, y);
};

/**
 * Receipts as the deciding Host records them, whatever the caller wrote: the recorded command, whose
 * it was and the code it ran on. Only a pass on the reviewed code stays Verified (ADR 0011).
 */
export const namedReceipts = (
  receipts: ReadonlyArray<CheckReceipt>,
  checks: ReadonlyArray<RecordedCheck>,
  attempt: Pick<Attempt, "hostId" | "sessionId">,
  judged: ReadonlyArray<CheckReceipt> = []
): ReadonlyArray<CheckReceipt> =>
  receipts.map((receipt) => {
    const known = judged.find((one) => sameCheck(one, receipt));

    if (known !== undefined) return known;

    if (!CheckReceipt.guards.Verified(receipt)) {
      const { ran: _claimed, ...reported } = receipt;

      return CheckReceipt.cases.Reported.make(reported);
    }

    const check = checks.find(({ reference }) => sameCommand(reference, receipt.item));

    return check === undefined || !Predicate.isTagged(check.item, "CommandExecution")
      ? CheckReceipt.cases.Verified.make({ label: receipt.label, item: receipt.item })
      : recordedReceipt(
          receipt,
          check.item,
          check.code ?? "unknown",
          receiptBelongsTo(receipt.item, attempt) ? "worker" : "lead"
        );
  });

const ON_CODE = { claimed: "the claimed code", merged: "the merged code" };

/** A receipt as a reviewer reads it, the claimant's words quoted apart from the Daemon's. */
export const receiptLine = (receipt: CheckReceipt) =>
  CheckReceipt.match(receipt, {
    Verified: ({ label, command, ranBy, code }) =>
      command === undefined
        ? `${frameInline(label)} (verified: a command Polaris recorded)`
        : `${frameInline(label)} (verified: the ${ranBy ?? "worker"} ran ${frameInline(command)}${code === undefined ? "" : ` on ${ON_CODE[code]}`})`,
    Reported: ({ label, text, command, exitCode, ran }) =>
      ran === undefined
        ? `${frameInline(label)} (reported${exitCode == null ? "" : `, exit ${exitCode}`}): ${frameInline(text)}`
        : `${frameInline(label)} (not verified: the ${ran.by} ran ${frameInline(command ?? "")} ${ranWords({ ...ran, ...(ran.directory !== undefined && { directory: frameInline(ran.directory) }) })})`,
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
