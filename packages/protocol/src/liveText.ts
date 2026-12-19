/**
 * An item's live text with a `Delta` applied (ENG-1508): a piece at `offset` replaces whatever sat
 * from there on, so a resent piece never doubles. With no offset, or one past the end (a piece
 * was lost), it appends, as every Delta did before `session.live-text`.
 */
export const applyLiveDelta = (live: string, offset: number | null, text: string): string =>
  offset === null || offset > live.length ? live + text : live.slice(0, offset) + text;
