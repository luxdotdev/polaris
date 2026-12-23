import { arrayOf, isObject, type Json, stringOf } from "../mcpWire.ts";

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

interface SizedFrame extends CallFrame {
  /** The heading as the gateway wrote it. */
  readonly heading: string;
}

/** The frames of a whole sized batch, or null when `output` isn't one for `tools`. */
const sizedFrames = (
  tools: ReadonlyArray<string>,
  output: string
): ReadonlyArray<SizedFrame> | null => {
  const suffix = /(ok|error) \[(\d+(?:,\d+)*)?\]/y;
  const frames: SizedFrame[] = [];
  let offset = 0;

  for (const [index, tool] of tools.entries()) {
    if (index > 0 && output[offset++] !== "\n") return null;
    const start = offset;
    const prefix = framePrefix(index, tool);

    if (!output.startsWith(prefix, offset)) return null;
    suffix.lastIndex = offset + prefix.length;
    const header = suffix.exec(output);

    if (header === null) return null;
    const frame = readTexts(output, suffix.lastIndex, header[2] ?? "");

    if (frame === null) return null;

    frames.push({
      heading: output.slice(start, suffix.lastIndex),
      ok: header[1] === "ok",
      texts: frame.texts,
    });
    offset = frame.end;
  }

  return offset === output.length ? frames : null;
};

const sizedCallFrames = (tools: ReadonlyArray<string>, output: string): ReadonlyArray<CallFrame> =>
  sizedFrames(tools, output)?.map(({ ok, texts }) => ({ ok, texts })) ?? [];

/** `after` cut into the same runs of pieces as `texts` holds of `before`; null when a text ends inside a piece. */
const regroup = (
  texts: ReadonlyArray<string>,
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>
) => {
  const grouped: string[] = [];
  let next = 0;

  for (const text of texts) {
    const start = next;
    let length = before[next++]?.length ?? Number.POSITIVE_INFINITY;

    while (length < text.length && next < before.length) length += 1 + before[next++]!.length;

    if (length !== text.length) return null;
    grouped.push(after.slice(start, next).join("\n"));
  }

  return next === before.length ? grouped : null;
};

/**
 * A sized batch with `change` applied to each text block and tool name and the lengths rewritten
 * to match, in the layout `texts` came in; null when `texts` isn't a sized batch of `tools`.
 */
export const rewriteSizedCallTexts = (
  tools: ReadonlyArray<string>,
  texts: ReadonlyArray<string>,
  change: (text: string) => string
): ReadonlyArray<string> | null => {
  const frames = sizedFrames(tools, texts.join("\n"));

  if (frames === null || frames.length === 0) return null;

  const changed = frames.flatMap((frame, index) => {
    const blocks = frame.texts.map(change);
    const lengths = blocks.map((block) => block.length);

    return [callHeading(index, change(tools[index]!), frame.ok, lengths), ...blocks];
  });

  return regroup(
    texts,
    frames.flatMap((frame) => [frame.heading, ...frame.texts]),
    changed
  );
};

const TEXT_FIELDS = new Set(["content", "result", "text", "output"]);

const mapTexts = (value: Json, change: (text: string) => string, depth = 0): Json => {
  const text = stringOf(value);

  if (text !== null) return change(text);

  if (depth >= 4) return value;
  const parts = arrayOf(value);

  if (parts !== null) return parts.map((part) => mapTexts(part, change, depth + 1));

  return isObject(value)
    ? Object.fromEntries(
        Object.entries(value).map(([key, part]) => [
          key,
          TEXT_FIELDS.has(key) ? mapTexts(part, change, depth + 1) : part,
        ])
      )
    : value;
};

/** The strings of a tool result, in order: the result itself, or under its text fields four levels deep. */
export const outputTexts = (output: Json): ReadonlyArray<string> => {
  const texts: string[] = [];

  mapTexts(output, (text) => {
    texts.push(text);

    return text;
  });

  return texts;
};

/** `rewriteSizedCallTexts` over a recorded `call` result, which keeps its shape. */
export const rewriteCallOutput = (
  tools: ReadonlyArray<string>,
  output: Json,
  change: (text: string) => string
): Json | null => {
  const texts = rewriteSizedCallTexts(tools, outputTexts(output), change);
  let next = 0;

  return texts === null ? null : mapTexts(output, () => texts[next++]!);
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
    : sizedCallFrames(tools, texts.join("\n"));

export const framedCallTexts = (
  tools: ReadonlyArray<string>,
  texts: ReadonlyArray<string>
): ReadonlyArray<ReadonlyArray<string>> => callFrames(tools, texts).map((frame) => frame.texts);
