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
  ["glued key", "_password=hunter2secret\nok"],
  ["YAML block", " ok\npassword: |\n  hunter2secret\n"],
  ["private key", " -----BEGIN PRIVATE KEY-----\nhunter2secret\n-----END PRIVATE KEY-----\n"],
])(
  "when the engine gives up, a %s credential after the run is not passed through",
  (_, tail) => {
    const text = `kept=1 ${"a".repeat(SIZE)}${tail}`;

    expect(redactWith(text, tokensWith(overflowingKey)).text).toBe("kept=[redacted]");
  },
  TIMEOUT_MS
);

test(
  "when the engine gives up, text before the run is still redacted and kept",
  () => {
    const text = `token=abc123 user=bob ${"a".repeat(SIZE)}`;

    expect(redactWith(text, tokensWith(overflowingKey)).text).toBe(
      "token=[redacted] user=[redacted]"
    );
  },
  TIMEOUT_MS
);

test(
  "after a give-up the next text is scanned with a pattern that works again",
  () => {
    const gaveUp = tokensWith(overflowingKey);
    const { tokens } = redactWith("a".repeat(SIZE), gaveUp);
    const words = "note ".repeat(SIZE / 5);

    expect(tokens).not.toBe(gaveUp);
    expect(redactWith(`${words}password=hunter2secret`, tokens).text).toBe(
      `${words}password=[redacted]`
    );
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
