import {
  asciiByte,
  formatRow,
  chunkOffset,
  hexByte,
  offsetLabel,
  printable,
  ROW_BYTES,
} from "./model.ts";
import type { ChunkReader } from "./reader.ts";

export function HexRow({
  row,
  size,
  reader,
  anchor,
  cursor,
  select,
  id,
  top,
  height,
}: {
  readonly row: number;
  readonly size: number;
  readonly reader: ChunkReader | null;
  readonly anchor: number;
  readonly cursor: number;
  readonly select: (offset: number, extend: boolean) => void;
  readonly id: string;
  readonly top: number;
  readonly height: number;
}) {
  const offset = row * ROW_BYTES;
  const bytes = reader?.cache.get(chunkOffset(offset));
  const local = offset - chunkOffset(offset);

  const formatted = formatRow(
    bytes?.subarray(local, local + Math.min(ROW_BYTES, size - offset)) ?? new Uint8Array()
  );

  const start = Math.min(anchor, cursor);
  const end = Math.max(anchor, cursor);

  const columns = Array.from({ length: ROW_BYTES }, (_, column) => {
    const index = offset + column;

    return { index, byte: bytes?.[index - chunkOffset(offset)], exists: index < size };
  });

  return (
    <div
      role="row"
      aria-rowindex={row + 1}
      className="absolute flex whitespace-pre"
      style={{ top, height, lineHeight: `${height}px` }}
    >
      <span
        role="rowheader"
        className="text-text-subtle pr-row-x"
        style={{ width: `${Math.max(8, Math.max(0, size - 1).toString(16).length) + 2}ch` }}
      >
        {offsetLabel(offset, size)}
      </span>
      {columns.map(({ index, byte, exists }, column) => (
        <span
          key={index}
          id={`${id}-${index}`}
          role="gridcell"
          aria-colindex={column + 2}
          aria-selected={exists && index >= start && index <= end}
          aria-label={
            exists
              ? `Offset ${offsetLabel(index, size)}, ${byte === undefined ? "loading" : `${hexByte(byte)}, ${printable(byte) ? asciiByte(byte) : "non-printable"}`}`
              : "End of file"
          }
          onPointerDown={(event) => {
            if (exists) {
              event.preventDefault();
              select(index, event.shiftKey);
            }
          }}
          onPointerEnter={(event) => {
            if (exists && event.buttons === 1) select(index, true);
          }}
          className={`inline-block w-[3ch] cursor-default ${exists && index >= start && index <= end ? "bg-fill-selected" : ""} ${index === cursor ? "outline-starlight outline -outline-offset-1" : ""}`}
        >
          {exists
            ? byte === undefined
              ? "·· "
              : `${formatted.hex.slice(column * 3, column * 3 + 2)} `
            : "   "}
        </span>
      ))}
      <span aria-hidden="true" className="border-hairline ml-row-x pl-row-x flex border-l">
        {columns.map(({ index, byte, exists }, column) => (
          <span
            key={index}
            onPointerDown={(event) => {
              if (exists) {
                event.preventDefault();
                select(index, event.shiftKey);
              }
            }}
            onPointerEnter={(event) => {
              if (exists && event.buttons === 1) select(index, true);
            }}
            className={`inline-block w-[1ch] ${exists && index >= start && index <= end ? "bg-fill-selected" : ""} ${byte === undefined || !printable(byte) ? "text-text-faint" : ""}`}
          >
            {exists ? (byte === undefined ? "·" : formatted.ascii[column]) : " "}
          </span>
        ))}
      </span>
    </div>
  );
}
