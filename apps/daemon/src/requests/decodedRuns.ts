/** Percent and base64 runs whose decoding still holds a known secret. */

/** A maximal base64 or base64url run long enough to hold a short secret. */
const BASE64_RUN = /[A-Za-z0-9+/_-]{8,}={0,2}/g;

/** What ends a run of URL-ish text; kept by split so the text rejoins unchanged. */
const RUN_BOUNDARY = /([\s"<>]+)/;

const PERCENT_ESCAPE = /%[0-9A-Fa-f]{2}/;

/** Percent escapes become bytes; literal text, a stray `%` too, stays its own UTF-8 bytes. */
export const percentDecoded = (run: string) =>
  Buffer.concat(
    run
      .split(/(%[0-9A-Fa-f]{2})/)
      .map((part, index) =>
        index % 2 === 1
          ? Buffer.from([Number.parseInt(part.slice(1), 16)])
          : Buffer.from(part, "utf8")
      )
  ).toString("utf8");

/** The run decoded from each of its first four offsets, so one embedded off a quantum boundary is read too. */
const base64Decodings = (run: string) => {
  const standard = run.replaceAll("-", "+").replaceAll("_", "/");

  return [0, 1, 2, 3].map((offset) =>
    Buffer.from(standard.slice(offset), "base64").toString("utf8")
  );
};

/** Layers of percent-encoding undone; each is a pass over the run, so the cost stays linear. */
export const MAX_PERCENT_LAYERS = 10;

/** Whether a run holds a secret at any percent layer, directly or in base64 inside it (`%2F`, `%2B`). */
const percentHolds = (run: string, holdsSecret: (decoded: string) => boolean) => {
  let decoded = run;

  for (let layer = 0; layer < MAX_PERCENT_LAYERS && PERCENT_ESCAPE.test(decoded); layer++) {
    decoded = percentDecoded(decoded);

    if (
      holdsSecret(decoded) ||
      [...decoded.matchAll(BASE64_RUN)].some((match) => base64Decodings(match[0]).some(holdsSecret))
    )
      return true;
  }

  return false;
};

/**
 * `text` with every run whose decoded form still holds a secret replaced by `mask`: percent
 * escapes in any mix and up to ten layers, and base64 that encloses a secret among other bytes.
 */
export const maskDecoded = (
  text: string,
  holdsSecret: (decoded: string) => boolean,
  mask: string
): string =>
  text
    .split(RUN_BOUNDARY)
    .map((run) => (PERCENT_ESCAPE.test(run) && percentHolds(run, holdsSecret) ? mask : run))
    .join("")
    .replace(BASE64_RUN, (run) => (base64Decodings(run).some(holdsSecret) ? mask : run));

/** Where `maskDecoded` would mask in `text`: percent and base64 runs whose decoding holds a secret. */
export const decodedRanges = (
  text: string,
  holdsSecret: (decoded: string) => boolean
): Array<{ start: number; end: number }> => {
  const ranges: Array<{ start: number; end: number }> = [];
  let offset = 0;

  for (const run of text.split(RUN_BOUNDARY)) {
    if (PERCENT_ESCAPE.test(run) && percentHolds(run, holdsSecret))
      ranges.push({ start: offset, end: offset + run.length });

    offset += run.length;
  }

  for (const match of text.matchAll(BASE64_RUN))
    if (base64Decodings(match[0]).some(holdsSecret))
      ranges.push({ start: match.index, end: match.index + match[0].length });

  return ranges;
};
