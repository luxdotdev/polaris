/** The here-documents of a shell command, in linear time. Pure. */

/** Opens one: `<<EOF`, `<<-'EOF'`. Not `<<<`, nor `$((1<<N))`. */
const OPENS = /(?<!<)<<-?[ \t]*(["']?)([\w.-]+)(?![\w.-]|\)\))\1/g;

/** A line that may close one, with what may follow the word there. */
const CLOSES = /^[ \t]*([\w.-]+)(?![^\s;&|)"'`])/gm;

/** The end of a line that isn't continued on the next. */
const LINE_END = /(?<!\\\r?)\n/g;

export interface HereDocument {
  readonly at: number;
  readonly quoted: boolean;
  readonly body: string;
}

export interface Split {
  /** The command without its documents. */
  readonly text: string;
  readonly documents: ReadonlyArray<HereDocument>;
}

interface Closing {
  readonly start: number;
  readonly end: number;
}

/** The lines that may close a document, by their word, the last first. */
const closingLines = (command: string) => {
  const lines = new Map<string, Array<Closing>>();

  for (const line of command.matchAll(CLOSES)) {
    const same = lines.get(line[1]!) ?? [];
    same.push({ start: line.index, end: line.index + line[0].length });
    lines.set(line[1]!, same);
  }

  for (const same of lines.values()) same.reverse();

  return lines;
};

/** `command` without its here-documents, the rest of each first line kept, and the documents. */
export const hereDocuments = (command: string): Split => {
  const documents: Array<HereDocument> = [];

  if (!command.includes("<<")) return { text: command, documents };
  const lines = closingLines(command);
  let text = "";
  let past = 0;
  let lineEnd = -1;

  for (const open of command.matchAll(OPENS)) {
    if (open.index < past) continue;
    const rest = open.index + open[0].length;

    if (lineEnd < rest) {
      LINE_END.lastIndex = rest;
      lineEnd = LINE_END.exec(command)?.index ?? command.length;
    }

    const same = lines.get(open[2]!) ?? [];

    while (same.length > 0 && same.at(-1)!.start <= lineEnd) same.pop();
    const close = same.at(-1);

    if (close === undefined) continue;
    documents.push({
      at: open.index,
      quoted: open[1] !== "",
      body: command.slice(lineEnd + 1, Math.max(lineEnd + 1, close.start - 1)),
    });
    text += `${command.slice(past, open.index)} ${command.slice(rest, lineEnd)}\n`;
    past = close.end;
  }

  return { text: text + command.slice(past), documents };
};
