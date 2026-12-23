const framePrefix = (index: number, tool: string) => `#${index + 1} ${tool}: `;

// The lengths count UTF-16 code units, like the receipt's digest slice.
export const callHeading = (
  index: number,
  tool: string,
  ok: boolean,
  lengths: ReadonlyArray<number>
) => `${framePrefix(index, tool)}${ok ? "ok" : "error"} [${lengths.join(",")}]`;

/** One call's part of a gateway result: whether it worked, and its text blocks. */
export interface CallFrame {
  readonly ok: boolean;
  readonly texts: ReadonlyArray<string>;
}

const readTexts = (output: string, offset: number, encodedLengths: string) => {
  const texts: string[] = [];
  let end = offset;

  for (const length of encodedLengths === "" ? [] : encodedLengths.split(",")) {
    if (output[end] !== "\n") return null;
    const start = end + 1;
    end = start + Number(length);

    if (end > output.length) return null;
    texts.push(output.slice(start, end));
  }

  return { texts, end };
};

const sizedFrames = (tools: ReadonlyArray<string>, output: string) => {
  const suffix = /(ok|error) \[(\d+(?:,\d+)*)?\]/y;
  const frames: CallFrame[] = [];
  let offset = 0;

  for (const [index, tool] of tools.entries()) {
    if (index > 0 && output[offset++] !== "\n") return [];
    const prefix = framePrefix(index, tool);

    if (!output.startsWith(prefix, offset)) return [];
    suffix.lastIndex = offset + prefix.length;
    const header = suffix.exec(output);

    if (header === null) return [];
    const frame = readTexts(output, suffix.lastIndex, header[2] ?? "");

    if (frame === null) return [];
    frames.push({ ok: header[1] === "ok", texts: frame.texts });
    offset = frame.end;
  }

  return offset === output.length ? frames : [];
};

const heading = /^#([1-9]\d*) (\S+): (ok|error)$/m;

const frameStart = /(?=^#[1-9]\d* \S+: (?:ok|error)$)/m;

// ACP may keep the text blocks separate or flatten them with newlines.
const splitFrames = (text: string) => {
  const parts = text.split(frameStart);

  return parts.map((part, i) => (i < parts.length - 1 ? part.slice(0, -1) : part));
};

const legacyFrames = (tools: ReadonlyArray<string>, texts: ReadonlyArray<string>) => {
  const frames: Array<{ ok: boolean; texts: string[] }> = [];

  for (const part of texts.flatMap(splitFrames)) {
    const match = heading.exec(part);

    if (match === null) {
      const previous = frames.at(-1);

      if (previous === undefined) return [];
      previous.texts.push(part);
    } else {
      const index = frames.length;

      if (match[1] !== String(index + 1) || match[2] !== tools[index]) return [];
      const body = part.slice(match[0].length + 1);
      frames.push({ ok: match[3] === "ok", texts: body === "" ? [] : [body] });
    }
  }

  return frames.length === tools.length ? frames : [];
};

/** Each call's frame, in order; empty when the output isn't the whole result of these calls. */
export const callFrames = (
  tools: ReadonlyArray<string>,
  texts: ReadonlyArray<string>
): ReadonlyArray<CallFrame> =>
  // Old gateway processes do not include block lengths in their headers.
  heading.test(texts[0]?.split("\n", 1)[0] ?? "")
    ? legacyFrames(tools, texts)
    : sizedFrames(tools, texts.join("\n"));

export const framedCallTexts = (
  tools: ReadonlyArray<string>,
  texts: ReadonlyArray<string>
): ReadonlyArray<ReadonlyArray<string>> => callFrames(tools, texts).map((frame) => frame.texts);
