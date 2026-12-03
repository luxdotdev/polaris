export const ROW_BYTES = 16;

export const CHUNK_BYTES = 64 * 1024;

export const COPY_LIMIT = 1024 * 1024;

export const hexByte = (byte: number) => byte.toString(16).padStart(2, "0");

export const printable = (byte: number) => byte >= 32 && byte <= 126;

export const asciiByte = (byte: number) => (printable(byte) ? String.fromCharCode(byte) : ".");

export const offsetLabel = (offset: number, size: number) =>
  offset.toString(16).padStart(Math.max(8, Math.max(0, size - 1).toString(16).length), "0");

export const formatRow = (bytes: Uint8Array) => ({
  hex: Array.from({ length: ROW_BYTES }, (_, index) =>
    bytes[index] === undefined ? "  " : hexByte(bytes[index])
  ).join(" "),
  ascii: Array.from(bytes, asciiByte).join("").padEnd(ROW_BYTES, " "),
});

export const chunkOffset = (offset: number) => Math.floor(offset / CHUNK_BYTES) * CHUNK_BYTES;

export const chunkRange = (start: number, end: number, size: number) => {
  const offsets: number[] = [];

  for (let offset = chunkOffset(start); offset < Math.min(end, size); offset += CHUNK_BYTES)
    offsets.push(offset);

  return offsets;
};

export const parseOffset = (input: string, size: number): number | null => {
  if (!/^(?:0x[\da-f]+|\d+)$/i.test(input.trim())) return null;
  const offset = Number(input.trim());

  return Number.isSafeInteger(offset) && offset >= 0 && offset < size ? offset : null;
};

// Chromium caps layout dimensions; the scrollbar represents the whole file without a giant spacer.
export const scrollGeometry = (size: number, height: number, rowHeight: number) => {
  const rows = Math.ceil(size / ROW_BYTES);
  const visible = Math.max(1, Math.floor(height / rowHeight));

  return {
    rows,
    visible,
    last: Math.max(0, rows - visible),
    extent: Math.min(8_000_000, Math.max(height, rows * rowHeight)),
  };
};

export class ChunkCache {
  private readonly chunks = new Map<number, Uint8Array>();
  constructor(readonly capacity = 8) {}
  get(offset: number) {
    const bytes = this.chunks.get(offset);

    if (bytes) {
      this.chunks.delete(offset);
      this.chunks.set(offset, bytes);
    }

    return bytes;
  }
  set(offset: number, bytes: Uint8Array) {
    this.chunks.delete(offset);
    this.chunks.set(offset, bytes);

    while (this.chunks.size > this.capacity) {
      const oldest = this.chunks.keys().next().value;

      if (oldest === undefined) break;
      this.chunks.delete(oldest);
    }
  }
  get byteLength() {
    return [...this.chunks.values()].reduce((sum, bytes) => sum + bytes.byteLength, 0);
  }
}

export const fileSizeLabel = (size: number) => {
  if (size < 1000) return `${size} bytes`;
  const unit = Math.min(4, Math.floor(Math.log10(size) / 3));

  return `${(size / 1000 ** unit).toFixed(1)} ${["bytes", "KB", "MB", "GB", "TB"][unit]}`;
};
