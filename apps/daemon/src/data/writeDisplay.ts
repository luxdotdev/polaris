/** Bound write-card display data without losing redacted change facts. */
import { dataJsonBytes, type DataValue } from "@polaris/protocol";
import { knownCredentials } from "./execution.ts";
import type { Column, RawResult } from "./values.ts";
import type { WriteInput } from "./writeExecution.ts";
import { credentialColumn, scrubLogText, scrubWriteValue } from "./writeRedaction.ts";

export function cappedPreview(
  before: { columns: ReadonlyArray<Column>; rows: DataValue[][]; raw?: RawResult | undefined },
  after: DataValue[][],
  input: WriteInput,
  changes?: ReadonlyArray<ReadonlyArray<boolean>>,
  /** The table is named like a credential (`api_tokens`), so every cell is hidden. */
  credentialTable = false
) {
  const hidden = (column: number) =>
    credentialTable || credentialColumn(before.columns[column]?.name ?? "");

  const columns = before.columns
    .slice(0, 256)
    .map((c) => scrubLogText(c.name, knownCredentials(input.connection)).slice(0, 256));

  const previewBefore: DataValue[][] = [];
  const previewAfter: DataValue[][] = [];
  const redactedCells: Array<{ row: number; column: number; changed: boolean }> = [];
  let bytes = dataJsonBytes(columns);

  const scrub = (row: DataValue[]) =>
    row
      .slice(0, 256)
      .map((value, i) =>
        hidden(i) ? "[redacted]" : scrubWriteValue(value, knownCredentials(input.connection))
      );

  for (let i = 0; i < Math.max(before.rows.length, after.length); i++) {
    const left = before.rows[i] ? scrub(before.rows[i]!) : undefined;
    const right = after[i] ? scrub(after[i]!) : undefined;

    // A change only a scrub hid is still reported, as in a hidden column.
    const scrubbedAway = (column: number) =>
      left !== undefined &&
      right !== undefined &&
      JSON.stringify(left[column]) === JSON.stringify(right[column]) &&
      JSON.stringify(before.rows[i]?.[column]) !== JSON.stringify(after[i]?.[column]);

    const cells = columns.flatMap((_, column) =>
      hidden(column) || scrubbedAway(column)
        ? [
            {
              row: i,
              column,
              changed:
                changes?.[i]?.[column] ??
                JSON.stringify(before.rows[i]?.[column]) !== JSON.stringify(after[i]?.[column]),
            },
          ]
        : []
    );

    bytes += dataJsonBytes(left ?? []) + dataJsonBytes(right ?? []) + dataJsonBytes(cells);

    if (bytes > 16000) break;

    if (left) previewBefore.push(left);

    if (right) previewAfter.push(right);

    redactedCells.push(...cells);
  }

  return {
    columns,
    before: previewBefore,
    after: previewAfter,
    redactedCells,
    truncated:
      before.columns.length > columns.length ||
      previewBefore.length < before.rows.length ||
      previewAfter.length < after.length,
  };
}
