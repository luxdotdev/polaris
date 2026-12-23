import { describe, expect, test } from "bun:test";
import { proseParts } from "./prose.ts";

const mono = (text: string) =>
  proseParts(text)
    .filter((p) => p.mono)
    .map((p) => p.text);

describe("proseParts", () => {
  test("paths and dotted names are mono; their punctuation and the prose around them aren't", () => {
    const text =
      "Trace in traces/pi-4/run.ndjson. It emits lead.ended then (lead.started), see /tmp and e.g. this.";

    expect(mono(text)).toEqual(["traces/pi-4/run.ndjson", "lead.ended", "lead.started"]);
    expect(
      proseParts(text)
        .map((p) => p.text)
        .join("")
    ).toBe(text);
  });

  test("whitespace is kept as written", () => {
    expect(proseParts("one\n\n  two").map((p) => p.text)).toEqual(["one\n\n  two"]);
  });
});
