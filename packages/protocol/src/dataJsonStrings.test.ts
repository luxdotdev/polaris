import { expect, test } from "bun:test";
import { replaceJsonStrings } from "./index.ts";

const strings = (text: string) => {
  const found: string[] = [];
  replaceJsonStrings(text, (quoted, end) => {
    found.push(quoted);

    return { text: quoted, end };
  });

  return found;
};

test("strings are found in valid, cut and invalid JSON text", () => {
  expect(strings(String.raw`{"a\"b": ["", "c\\"], "d": 1}`)).toEqual([
    String.raw`"a\"b"`,
    '""',
    String.raw`"c\\"`,
    '"d"',
  ]);
  // An escaped quote opens one too when the string before it never closes.
  expect(strings(String.raw`"open \"key\": "`)).toEqual([String.raw`"open \"key\": "`]);
  expect(strings(String.raw`"\"a" "b`)).toEqual([String.raw`"\"a"`]);
  expect(strings(String.raw`\"`)).toEqual([]);
});

test("a string left alone lets a later one inside what follows be replaced", () => {
  expect(
    replaceJsonStrings('"a" "b": "c"', (quoted, end, stringAt) => {
      const value = stringAt(end + 2);

      return value === undefined
        ? undefined
        : { text: `${quoted}: "x"`, end: end + 2 + value.length };
    })
  ).toBe('"a" "b": "x"');
});
