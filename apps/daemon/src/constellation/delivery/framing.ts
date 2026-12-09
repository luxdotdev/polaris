const lineBreak = /[\n\r\v\f\u0085\u2028\u2029]/u;

const escapeControl = (char: string) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;

/** Keep authored text inside its label, including across non-LF line breaks. */
export const frameText = (text: string, style: "block" | "inline" | "folded" = "block"): string => {
  if (style === "inline")
    return JSON.stringify(text).replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, escapeControl);

  if (style === "folded")
    return text
      .replace(/[\s\u0085]+/gu, " ")
      .trim()
      .replace(/[\p{Cc}\p{Bidi_Control}]/gu, escapeControl);

  return `> ${text.replace(/\r\n|[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, (char) =>
    lineBreak.test(char) ? "\n> " : escapeControl(char)
  )}`;
};

/** Quote a free-text leaf of a structured row, never the row itself. */
export const frameInline = (text: string): string => frameText(text, "inline");

/** One row's worth of a finding's text: every line break and control shows as an escape. */
export const frameLine = (text: string): string =>
  text.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, (char) =>
    char === "\t" ? char : escapeControl(char)
  );

/** A finding as rows that each begin with its code or `Fix:`, never with interpolated text. */
export const findingRows = (finding: {
  readonly code: string;
  readonly message: string;
  readonly fix: string;
}): ReadonlyArray<string> =>
  finding.fix.trim() === ""
    ? [`${frameLine(finding.code)}: ${frameLine(finding.message)}`]
    : [
        `${frameLine(finding.code)}: ${frameLine(finding.message)}`,
        `Fix: ${frameLine(finding.fix)}`,
      ];
