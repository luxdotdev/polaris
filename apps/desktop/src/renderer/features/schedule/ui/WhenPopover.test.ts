import { expect, test } from "bun:test";
import { readingOf } from "./WhenPopover.tsx";

test("a reading that couldn't reach the host says so in plain words, naming it", () => {
  const reading = readingOf(
    { ok: false, error: { code: "TransportError", message: "socket hang up (ECONNRESET)" } },
    "devbox"
  );

  expect(reading).toEqual({
    kind: "refused",
    message:
      "Polaris couldn't reach devbox to read that. Pick a preset, or try again once it's back.",
  });
});

test("a refusal from the Daemon keeps its own words", () => {
  const reading = readingOf(
    { ok: false, error: { code: "InvalidInput", message: "Words are limited to 200 characters" } },
    "devbox"
  );

  expect(reading).toEqual({ kind: "refused", message: "Words are limited to 200 characters" });
});
