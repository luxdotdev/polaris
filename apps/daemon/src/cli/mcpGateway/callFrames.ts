export const callHeading = (index: number, tool: string, ok: boolean) =>
  `#${index + 1} ${tool}: ${ok ? "ok" : "error"}`;

const heading = /^#([1-9]\d*) (\S+): (?:ok|error)$/m;

const frameStart = new RegExp(`(?=${heading.source})`, "m");

// ACP may keep the text blocks separate or flatten them with newlines.
const splitFrames = (text: string) => {
  const parts = text.split(frameStart);

  return parts.map((part, i) => (i < parts.length - 1 ? part.slice(0, -1) : part));
};

export const framedCallTexts = (
  tools: ReadonlyArray<string>,
  texts: ReadonlyArray<string>
): ReadonlyArray<ReadonlyArray<string>> => {
  const frames: string[][] = [];

  for (const part of texts.flatMap(splitFrames)) {
    const match = heading.exec(part);

    if (match === null) {
      const previous = frames.at(-1);

      if (previous === undefined) return [];
      previous.push(part);
    } else {
      const index = frames.length;

      if (match[1] !== String(index + 1) || match[2] !== tools[index]) return [];
      const body = part.slice(match[0].length + 1);
      frames.push(body === "" ? [] : [body]);
    }
  }

  return frames.length === tools.length ? frames : [];
};
