import { expect, test } from "bun:test";
import { numbered } from "./numbered.ts";

test.each<readonly [string, string]>([
  [String.raw`(?<a>x)(y)|(?<b>z)`, "xy z"],
  [String.raw`(?<q>\\*["'])(?<word>\w+)\k<q>`, `say \\"hi\\" and 'yo' "no'`],
  [String.raw`(?<!\w)(?<key>[\w(?<x>]+)(?=(?<sep>[:=]))`, "a=1 b(:2 <c>=3"],
  [String.raw`\((?<arg>\d+)\)|(?:n)(?<n>\d)|(?<end>$)`, "f(12) n3"],
])("the numbered form of %s finds what the named one does", (source, text) => {
  const { source: plain, at } = numbered(source);
  const named = new RegExp(source, "g");
  const byNumber = new RegExp(plain, "g");

  expect(plain).not.toContain("(?<a>");

  for (let match = named.exec(text); match?.[0]; match = named.exec(text)) {
    const same = byNumber.exec(text);

    expect(same?.index).toBe(match.index);
    expect(same?.[0]).toBe(match[0]);

    for (const [name, value] of Object.entries(match.groups ?? {})) {
      expect(same?.[at(name)], name).toBe(value);
    }
  }
});

test("a name the pattern lacks reads as an unset group", () => {
  const { source, at } = numbered("(?<a>x)");

  expect(new RegExp(source).exec("x")?.[at("missing")]).toBeUndefined();
});
