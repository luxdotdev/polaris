/** Read one literal path's patch in checkout coordinates (ADR 0129). */
export type Span = { readonly start: number; readonly end: number };

export const overlaps = (a: Span, b: Span) => a.start <= b.end && b.start <= a.end;

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm;

export const linesOf = (text: string) => {
  if (text === "" || text.includes("\0")) return 0;
  let lines = text.endsWith("\n") ? 0 : 1;

  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines += 1;

  return lines;
};

const fileBody = (body: string) => {
  const contents: Array<string> = [];
  const changed: Array<Span> = [];
  let addedFrom: number | undefined;
  let removed = false;

  const flush = () => {
    const end = contents.length;

    if (addedFrom !== undefined) changed.push({ start: addedFrom, end });
    // A pure removal touches the boundary between its neighbouring current lines.
    else if (removed) changed.push({ start: end, end: end + 1 });
    addedFrom = undefined;
    removed = false;
  };

  for (const line of body.split("\n")) {
    if (line.startsWith("-")) removed = true;
    else if (line.startsWith("+")) {
      addedFrom ??= contents.length + 1;
      contents.push(line.slice(1));
    } else if (line.startsWith(" ")) {
      flush();
      contents.push(line.slice(1));
    }
  }

  flush();

  return { text: contents.join("\n"), lines: contents.length, changed };
};

/** Full context gives the current source without opening a path supplied by a recorder. */
export const fileEdit = (patch: string) => {
  const [hunk, extra] = patch.matchAll(HUNK);

  if (hunk === undefined || extra !== undefined || hunk.index === undefined) return undefined;

  if (/^(?:old mode |new mode |deleted file mode |new file mode (?!100(?:644|755)$))/m.test(patch))
    return undefined;
  const header = patch.indexOf("\n", hunk.index);
  const start = Number(hunk[1]);
  const remaining = Number(hunk[2] ?? 1);

  if (header < 0 || start !== 1 || remaining === 0) return undefined;
  const file = fileBody(patch.slice(header + 1));

  return file.lines === remaining && file.changed.length > 0 ? file : undefined;
};
