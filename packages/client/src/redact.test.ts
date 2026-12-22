import { expect, test } from "bun:test";
import { redactText } from "./redact.ts";

const megabyte = 1024 * 1024;

// How long these take is checked in redact/linear.nightly.test.ts.
test.each([
  ["a long non-key", `token${"a".repeat(megabyte)}: `, `token${"a".repeat(megabyte)}: `],
  ["an unterminated quoted value", `password='${"a".repeat(megabyte)}`, "password=[redacted]"],
  [
    "a run of question marks in a URL",
    `https://x/?${"?".repeat(megabyte)}`,
    `https://x/?${"?".repeat(megabyte)}`,
  ],
  ["repeated partial JWTs", "eyJ-".repeat(megabyte / 4), "eyJ-".repeat(megabyte / 4)],
])(
  "redactText keeps or redacts %s on a 1 MiB line",
  (_label, input, expected) => {
    expect(redactText(input)).toBe(expected);
  },
  // One 1 MiB call has taken over 5 s on a CI runner; ENG-1516 tracks the slow regex path.
  60_000
);
