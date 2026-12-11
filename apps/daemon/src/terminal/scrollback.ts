/** A byte ring buffer of whole chunks, trimmed from the front to `capacity`. */
export class Scrollback {
  private chunks: Array<Uint8Array> = [];
  private size = 0;
  constructor(readonly capacity: number) {}

  push(chunk: Uint8Array): void {
    if (chunk.byteLength >= this.capacity) {
      this.chunks = [chunk.slice(chunk.byteLength - this.capacity)];
      this.size = this.capacity;

      return;
    }

    this.chunks.push(chunk);
    this.size += chunk.byteLength;

    while (this.size > this.capacity) {
      const first = this.chunks[0]!;
      const excess = this.size - this.capacity;

      if (first.byteLength <= excess) {
        this.chunks.shift();
        this.size -= first.byteLength;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.size -= excess;
      }
    }
  }

  snapshot(): Uint8Array {
    const out = new Uint8Array(this.size);
    let at = 0;

    for (const chunk of this.chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }

    return out;
  }

  get byteLength(): number {
    return this.size;
  }
}
