/** Read one literal path's patch in checkout coordinates (ADR 0129). */
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;

export const linesOf = (text: string) => {
  if (text === "" || text.includes("\0")) return 0;
  let lines = text.endsWith("\n") ? 0 : 1;

  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines += 1;

  return lines;
};

/** Full context gives the current source without opening a path supplied by a recorder. */
export const editedSource = (patch: string) => {
  const [hunk, extra] = patch.matchAll(HUNK);

  if (hunk === undefined || extra !== undefined || hunk.index === undefined) return undefined;

  if (/^(?:old mode |new mode |deleted file mode |new file mode (?!100(?:644|755)$))/m.test(patch))
    return undefined;
  const header = patch.indexOf("\n", hunk.index);
  const start = Number(hunk[1]);
  const remaining = Number(hunk[2] ?? 1);

  if (header < 0 || start !== 1 || remaining === 0) return undefined;

  const lines = patch
    .slice(header + 1)
    .split("\n")
    .filter((line) => line.startsWith(" ") || line.startsWith("+"))
    .map((line) => line.slice(1));

  return lines.length === remaining ? lines.join("\n") : undefined;
};
