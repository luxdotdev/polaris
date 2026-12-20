/** One text or reasoning item OpenCode is streaming, and what it has said so far. */
export interface Stream {
  readonly sessionId: string;
  readonly itemId: string;
  readonly kind: "text" | "reasoning";
  text: string;
  /** Its first delta went out; until then its text is blank and held back. */
  shown: boolean;
}

/**
 * The text and reasoning items still streaming. Blank leading text is held back, since an item
 * whose text stays blank never completes; one the run ends without completing is taken to close.
 */
export class ContentStreams {
  private readonly open = new Map<string, Stream>();

  /** The text to stream for a delta: the held-back text with it once the item says something. */
  delta(stream: Omit<Stream, "text" | "shown">, delta: string): string | null {
    const key = `${stream.sessionId}:${stream.itemId}`;
    const open = this.open.get(key) ?? { ...stream, text: "", shown: false };
    this.open.set(key, open);
    open.text += delta;

    if (open.shown) return delta;

    if (open.text.trim() === "") return null;
    open.shown = true;

    return open.text;
  }

  /** The item completed (or ended blank): it streams no more. */
  end(sessionId: string, itemId: string): void {
    this.open.delete(`${sessionId}:${itemId}`);
  }

  /** Takes a session's items that streamed text but never completed. */
  take(sessionId: string): ReadonlyArray<Stream> {
    const taken: Array<Stream> = [];

    for (const [key, stream] of this.open) {
      if (stream.sessionId !== sessionId) continue;
      this.open.delete(key);

      if (stream.shown) taken.push(stream);
    }

    return taken;
  }
}
