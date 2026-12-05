/** A Loop command's output in a few words: the count it reported, else its last line. */

const COUNTED =
  /(\d[\d,]*)\s+(errors?|problems?|failures?|failed|fail|violations?|warnings?|issues?)\b/gi;

/** Warnings only count when nothing worse was reported. */
const WEIGHT: ReadonlyArray<RegExp> = [/^(error|problem|fail|violation|issue)/i, /^warning/i];

const SUMMARY_MAX = 120;

const cut = (text: string) =>
  text.length <= SUMMARY_MAX ? text : `${text.slice(0, SUMMARY_MAX - 1)}…`;

// oxlint-disable-next-line no-control-regex -- ANSI colour codes are control characters.
const plain = (text: string) => text.replace(/\u001B\[[0-9;]*[A-Za-z]/g, "");

const reported = (output: string) => {
  const found = [...output.matchAll(COUNTED)].map((m) => ({
    count: Number(m[1]!.replaceAll(",", "")),
    word: m[2]!.toLowerCase(),
  }));

  for (const kind of WEIGHT) {
    const last = found.findLast((f) => kind.test(f.word));

    if (last !== undefined) return last;
  }

  return undefined;
};

/** `summary` is what the Lead reads ("12 errors"); `count` is the figure for "was 31". */
export const summarize = (output: string, exitCode: number) => {
  const text = plain(output);
  const last = reported(text);

  if (last !== undefined && Number.isSafeInteger(last.count))
    return { summary: `${last.count} ${last.word}`, count: last.count };

  const line =
    text
      .split("\n")
      .findLast((l) => l.trim() !== "")
      ?.trim() ?? "";

  if (exitCode === 0) return { summary: "passed", count: null };

  return {
    summary: line === "" ? `exit ${exitCode}` : cut(`exit ${exitCode}: ${line}`),
    count: null,
  };
};
