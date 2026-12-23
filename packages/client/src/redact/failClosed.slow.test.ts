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
  "a give-up hides to the end of the line, and the scan goes on with a fresh pattern",
  () => {
    const tail = `\n${"note ".repeat(64)}password=hunter2secret end`;
    const gaveUp = tokensWith(overflowingKey);
    const redacted = redactWith(`${"a".repeat(SIZE)}${tail}`, gaveUp);

    expect(redacted.text).toBe(`[redacted]\n${"note ".repeat(64)}password=[redacted]`);
    expect(redacted.tokens).not.toBe(gaveUp);
  },
  TIMEOUT_MS
);

const pemBody = "QUJD\n".repeat(2000);

// The scan must not go on inside a value: its tail would have no key in front of it.
test.each([
  ["a value whose key the run is glued to", `${"a".repeat(SIZE)}_password=TAILSECRET\nok`],
  [
    "a private key",
    `${"a".repeat(SIZE)} -----BEGIN PRIVATE KEY-----\n${pemBody}TAILSECRET\n-----END PRIVATE KEY-----\nok`,
  ],
])(
  "a give-up never resumes inside %s",
  (_, text) => {
    const redacted = redactWith(text, tokensWith(overflowingKey)).text;

    expect(redacted.includes("TAILSECRET")).toBe(false);
    expect(redacted.endsWith("\nok")).toBe(true);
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
