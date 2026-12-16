import { expect, test } from "bun:test";
import { shellWords } from "./shellWords.ts";

const replaced = (count: number) => "�".repeat(count);

// Bytes bash 5.2 wrote under C.UTF-8 on Linux x64 (ENG-1448); each invalid byte decodes to one U+FFFD.
test.each([
  ["a lone high surrogate (ED A0 80)", "$'\\uD800'", replaced(3)],
  ["a lone low surrogate after a bare \\u", "$'\\u\\uDFFFa'", `\\u${replaced(3)}a`],
  ["a code point past U+10FFFF (F4 90 80 80)", "$'\\U110000'", replaced(4)],
  ["a 6-byte code point (FD BF BF BF BF BF)", "$'\\U7FFFFFFF'", replaced(6)],
  ["a value past 0x7FFFFFFF, which writes nothing", "$'a\\U80000000b'", "ab"],
])("shellWords reads %s as bash 5 in a UTF-8 locale does", (_, cmd, word) => {
  expect(shellWords(cmd)).toEqual([word]);
});
