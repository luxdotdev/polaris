import { expect, test } from "bun:test";
import { Predicate } from "effect";
import { type Json, redactValid, textRedactor } from "./redaction.ts";

const text = textRedactor(["hunter22"])!;

// SAFETY: a non-array object Json is a JsonObject, whose values are Json.
const field = (value: Json, key: string) =>
  Predicate.isObject(value) && !Array.isArray(value) ? (value as Record<string, Json>)[key] : null;

test("a string whose schema rejects the marker is replaced whole, not left holding the secret", () => {
  const valid = (candidate: Json) => {
    const url = field(candidate, "url");
    const status = field(candidate, "status");

    return (
      Predicate.isString(url) &&
      !url.includes("[") &&
      Predicate.isString(status) &&
      ["hunter22", "done"].includes(status)
    );
  };

  const out = redactValid(
    { url: "https://x.test/?k=hunter22", status: "hunter22", note: "say hunter22" },
    text,
    valid
  );

  expect(out).toEqual({ url: "redacted", status: "hunter22", note: "say [secret]" });
});
