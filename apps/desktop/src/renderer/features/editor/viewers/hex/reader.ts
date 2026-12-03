import type { BinaryFile } from "../index.ts";
import { CHUNK_BYTES, ChunkCache } from "./model.ts";

/** Two reads at a time, including cancelled IPC still settling; late results never enter the cache. */
export class ChunkReader {
  readonly cache = new ChunkCache();
  private wanted: readonly number[] = [];
  private readonly active = new Map<number, AbortController>();
  private readonly failed = new Set<number>();
  private disposed = false;
  error = false;
  constructor(
    private readonly file: BinaryFile,
    private readonly changed: () => void
  ) {}
  activate() {
    this.disposed = false;
  }
  window(offsets: readonly number[]) {
    this.wanted = offsets;

    for (const [offset, controller] of this.active)
      if (!offsets.includes(offset)) controller.abort();

    for (const offset of this.failed) if (!offsets.includes(offset)) this.failed.delete(offset);
    this.error = offsets.some((offset) => this.failed.has(offset));
    this.pump();
  }
  retry() {
    this.failed.clear();
    this.error = false;
    this.pump();
  }
  dispose() {
    this.disposed = true;

    for (const controller of this.active.values()) controller.abort();
  }
  private pump() {
    if (this.disposed) return;

    for (const offset of this.wanted) {
      if (this.active.size >= 2) break;

      if (this.cache.get(offset) || this.active.has(offset) || this.failed.has(offset)) continue;
      const controller = new AbortController();
      this.active.set(offset, controller);
      void this.load(offset, controller);
    }
  }
  private async load(offset: number, controller: AbortController) {
    try {
      const length = Math.min(CHUNK_BYTES, this.file.size - offset);
      const bytes = await this.file.read(offset, length, controller.signal);

      if (controller.signal.aborted || this.disposed) return;

      if (bytes.length !== length) throw new Error("File changed while reading");
      this.cache.set(offset, bytes);
    } catch {
      if (!controller.signal.aborted && !this.disposed) {
        this.failed.add(offset);
        this.error = true;
      }
    } finally {
      this.active.delete(offset);

      if (!this.disposed) {
        this.changed();
        this.pump();
      }
    }
  }
}
