import { Command, CommandId, Sequence, type SessionId } from "@polaris/protocol";
import { Effect, Exit, Predicate } from "effect";
import type { SqlClient, SqlError } from "effect/sql";
import { CommitResult, type Rejection } from "./commitOptions.ts";
import { RejectionJson, storeError } from "./projection.ts";
import { isResetReceipt } from "./resetReceipt.ts";

export const FOREGROUND_REPORT_PREFIX = "subagent-foreground:";

/** The scheduler's firings and its callers' change receipts (`schedules/firing.ts`). */
export const SCHEDULE_RECEIPT = /^schedules?:/u;

export type ReceiptNamespace = "reset" | "schedule" | "startup" | "subagent-foreground";

export const reservedReceiptNamespace = (id: CommandId): ReceiptNamespace | undefined => {
  if (isResetReceipt(id)) return "reset";

  if (id.startsWith(FOREGROUND_REPORT_PREFIX)) return "subagent-foreground";

  if (id.endsWith(":start") || id.endsWith(":startup-failed")) return "startup";

  if (SCHEDULE_RECEIPT.test(id)) return "schedule";

  return undefined;
};

export interface Receipt {
  readonly sequence: number | null;
  readonly rejection: Rejection | null;
}

/** What a command whose receipt is already written answers. */
const replayed = ({ sequence, rejection }: Receipt): Exit.Exit<CommitResult, Rejection> =>
  rejection === null
    ? Exit.succeed(
        CommitResult.Duplicate({ sequence: sequence === null ? null : Sequence.make(sequence) })
      )
    : Exit.fail(rejection);

/** The part of a commit batch its receipts are read from and written to. */
interface ReceiptBatch {
  readonly now: string;
  readonly writes: Array<Effect.Effect<unknown, SqlError.SqlError>>;
  /** Receipts written earlier in this batch, not yet visible in SQL. */
  readonly receipts: Map<CommandId, Receipt>;
}

export const commandReceipts = (sql: SqlClient.SqlClient) => {
  const find = (batch: ReceiptBatch, commandId: CommandId) =>
    Effect.suspend(() => {
      const known = batch.receipts.get(commandId);

      if (known !== undefined) return Effect.succeed<Receipt | undefined>(known);

      return sql<{ sequence: number | null; rejection: string | null }>`
        SELECT sequence, rejection FROM command_receipts WHERE command_id = ${commandId}`.pipe(
        Effect.map(([row]): Receipt | undefined =>
          row === undefined
            ? undefined
            : {
                sequence: row.sequence,
                rejection: row.rejection === null ? null : RejectionJson.decode(row.rejection),
              }
        ),
        Effect.mapError(storeError("read a command receipt"))
      );
    });

  const write = (batch: ReceiptBatch, commandId: CommandId, receipt: Receipt) => {
    batch.writes.push(
      sql`INSERT INTO command_receipts ${sql.insert({
        command_id: commandId,
        sequence: receipt.sequence,
        rejection: receipt.rejection === null ? null : RejectionJson.encode(receipt.rejection),
        recorded_at: batch.now,
      })}`
    );
    batch.receipts.set(commandId, receipt);
  };

  /** A second id for an accepted command: its own later retry then answers `Duplicate`. */
  const alias = Effect.fnUntraced(function* (
    batch: ReceiptBatch,
    commandId: CommandId,
    sequence: number | null
  ) {
    if ((yield* find(batch, commandId)) === undefined)
      write(batch, commandId, { sequence, rejection: null });
  });

  /** The answer of a command already receipted, or undefined when it has yet to be decided. */
  const replay = (batch: ReceiptBatch, commandId: CommandId) =>
    Effect.map(find(batch, commandId), (receipt) =>
      receipt === undefined ? undefined : replayed(receipt)
    );

  return { replay, write, alias };
};

/**
 * The command id an Agent Session's cross-session command commits under (ENG-1326, V-83). The
 * caller picks its `commandId` freely, and every event the command commits carries it to the
 * target's readers; a digest of the caller and that id says nothing and still retries as one.
 * `caller` is null for an agent whose session cannot be identified.
 */
export const agentCommandId = (caller: SessionId | null, id: CommandId) =>
  CommandId.make(
    `agent:${new Bun.CryptoHasher("sha256").update(JSON.stringify([caller, id])).digest("hex")}`
  );

/** `input` as it commits; a command to the caller's own session keeps its id. */
export const opaqueAgentCommand = (
  caller: SessionId,
  input: { readonly commandId: CommandId; readonly command: Command }
) => {
  const { command } = input;

  if ("sessionId" in command && command.sessionId === caller) return input;

  return {
    commandId: agentCommandId(caller, input.commandId),
    // A recall names its Steer by the id the caller sent it under.
    command: Predicate.isTagged(command, "RecallSteer")
      ? Command.cases.RecallSteer.make({
          ...command,
          steerId: agentCommandId(caller, command.steerId),
        })
      : command,
  };
};
