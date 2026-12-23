/** Sender-written text without the controls that could reorder it to read as something else. */
export const withoutBidi = (text: string): string =>
  text.replaceAll(/\p{Bidi_Control}/gu, "").trim();
