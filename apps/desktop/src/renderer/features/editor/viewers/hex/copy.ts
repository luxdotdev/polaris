import type { BinaryFile } from "../index.ts";
import { CHUNK_BYTES, COPY_LIMIT, hexByte } from "./model.ts";

export async function selectionText(
  file: BinaryFile,
  start: number,
  end: number,
  text: boolean,
  signal: AbortSignal
) {
  if (end - start > COPY_LIMIT) throw new Error("Copy up to 1 MiB at a time");
  const parts: string[] = [];
  const decoder = new TextDecoder();

  for (let offset = start; offset < end; offset += CHUNK_BYTES) {
    const length = Math.min(CHUNK_BYTES, end - offset);
    const bytes = await file.read(offset, length, signal);
    signal.throwIfAborted();

    if (bytes.length !== length) throw new Error("File changed while reading");
    parts.push(
      text
        ? decoder.decode(bytes, { stream: offset + length < end })
        : Array.from(bytes, hexByte).join(" ")
    );
  }

  return parts.join(text ? "" : " ");
}
