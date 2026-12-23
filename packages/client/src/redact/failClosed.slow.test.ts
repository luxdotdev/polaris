import { expect, test } from "bun:test";
import { redactText, redactWith, tokensWith } from "./index.ts";

// ENG-1516: the key rule as it was, a repeated group that overflows JSC's regex stack on a long
// word. It stands in for any rule that makes the engine give up.
const overflowingKey = String.raw`(?<![\w.-])(?<label>(?:[\w.-]|\\u[0-9a-fA-F]{4})+)[^\S\r\n]*(?<sep>[:=])`;

const SIZE = 1024 * 1024;

/** A give-up costs the engine's whole backtracking budget; a loaded runner needs room for a few. */
const TIMEOUT_MS = 60_000;

test(
  "the stand-in rule makes the engine give up",
  () => {
    const { pattern } = tokensWith(overflowingKey);

    // `$` matches at the end of any text, so a null is the engine giving up.
    expect(pattern.exec("a".repeat(SIZE)) === null).toBe(true);
    expect(pattern.exec("a".repeat(64))?.index).toBe(64);
  },
  TIMEOUT_MS
);

test.each([
  ["key", " password=hunter2secret"],
  ["header", "\nAuthorization: Bearer hunter2secret"],
  ["URL", " https://h.example/?token=hunter2secret"],
  ["later run", ` ok ${"b".repeat(SIZE)} password=hunter2secret`],
])(
  "when the engine gives up, a %s credential after the run is not passed through",
  (_, tail) => {
    const text = `kept=1 ${"a".repeat(SIZE)}${tail}`;
    const redacted = redactWith(text, tokensWith(overflowingKey)).text;

    expect(redacted.includes("hunter2secret")).toBe(false);
    expect(redacted.startsWith("kept=")).toBe(true);
  },
  TIMEOUT_MS
);

test(
  "when the engine gives up, text before the run is still redacted and kept",
  () => {
    const text = `token=abc123 user=bob ${"a".repeat(SIZE)}`;
    const redacted = redactWith(text, tokensWith(overflowingKey)).text;

    expect(redacted.startsWith("token=[redacted] user=")).toBe(true);
  },
  TIMEOUT_MS
);

test(
  "a give-up hides one stretch, and the scan goes on with a pattern that works again",
  () => {
    const tail = `\n${"note ".repeat(64)}password=hunter2secret end`;
    const text = `${"a".repeat(SIZE)}${tail}`;
    const gaveUp = tokensWith(overflowingKey);
    const redacted = redactWith(text, gaveUp);

    expect(redacted.text.endsWith(`${"note ".repeat(64)}password=[redacted]`)).toBe(true);
    // 4096 characters became the marker; the rest of the run is as written.
    const hidden = 4096 - "[redacted]".length + "hunter2secret end".length - "[redacted]".length;

    expect(redacted.text.length).toBe(text.length - hidden);
    expect(redacted.tokens).not.toBe(gaveUp);
  },
  TIMEOUT_MS
);

test(
  "the shipped pattern never needs the fallback on a megabyte of one word",
  () => {
    const text = `${"a".repeat(SIZE)} ${"a.".repeat(SIZE / 2)} ${"a-".repeat(SIZE / 2)}`;

    expect(redactText(text) === text).toBe(true);
  },
  TIMEOUT_MS
);
