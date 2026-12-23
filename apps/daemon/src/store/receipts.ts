import type { CommandId } from "@polaris/protocol";
import { Effect } from "effect";
import type { SqlClient, SqlError } from "effect/sql";
import type { Rejection } from "./commitOptions.ts";
import { RejectionJson, storeError } from "./projection.ts";

export interface Receipt {
  readonly sequence: number | null;
  readonly rejection: Rejection | null;
}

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

  return { find, write, alias };
};
