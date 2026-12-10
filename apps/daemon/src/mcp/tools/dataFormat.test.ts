import { expect, test } from "bun:test";
import { DataValueTags } from "@polaris/protocol";
import { dataValue } from "./dataFormat.ts";

test("an earlier duplicate credential key is masked when the last one already says [redacted] (V-294)", () => {
  for (const text of [
    '{"api_token":["REAL_SECRET"],"api_token":"[redacted]"}',
    '{"pin":987654,"pin":"[redacted]"}',
  ]) {
    const shown = dataValue(DataValueTags.cases.Json.make({ text }), "meta", []);

    expect(JSON.stringify(shown)).not.toMatch(/REAL_SECRET|987654/);
  }
});

test("Json without a credential key keeps its own text", () => {
  const text = '{ "name": "ok",  "n": 1 }';

  expect(dataValue(DataValueTags.cases.Json.make({ text }), "meta", [])).toBe(text);
});
