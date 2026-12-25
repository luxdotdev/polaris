import { expect, test } from "bun:test";
import fc from "fast-check";
import { cleanDeviceName, DEVICE_NAME_MAX } from "./deviceName.ts";

test("names people give their machines come through whole", () => {
  for (const name of [
    "MacBook Air",
    "Zoë's PC — büro",
    "रवि का लैपटॉप",
    "玛雅的电脑",
    "build-box 🚀",
  ])
    expect(cleanDeviceName(name)).toBe(name);
});

test.each([
  ["a second log line", "Mac\n2:41 PM  You revoked Alex", "Mac 2:41 PM You revoked Alex"],
  ["terminal escapes", "\u001b[31mMac\u0007", "[31mMac"],
  ["text that reads backwards", "Mac \u202Ednatsni\u2066", "Mac dnatsni"],
  ["zero-width padding", "M\u200Ba\u200Dc\uFEFF", "Mac"],
  ["only what can't be seen", " \u200B\u3164\u2028\t ", null],
  ["nothing", "", null],
])("a name with %s is one plain line, or none", (_, announced, shown) => {
  expect(cleanDeviceName(announced)).toBe(shown);
});

/** Any string, with what a hostile name would use made common; lone surrogates included. */
const announced = fc
  .array(
    fc.oneof(
      fc.constantFrom("\n", "\u0000", "\u001b", "\u202E", "\u2066", "\u200D", "\u2028", "\u3164"),
      fc.constantFrom(
        "\uD83D",
        "\uDE80",
        "🚀",
        "\u0301",
        "\u0301\u0301\u0301\u0301\u0301",
        " ",
        "\u00A0"
      ),
      fc.string({ unit: "binary", maxLength: 80 })
    ),
    { maxLength: 60 }
  )
  .map((parts) => parts.join(""));

test("whatever a device announces, its name is short, visible, whole characters on one line", () => {
  fc.assert(
    fc.property(announced, (raw) => {
      const name = cleanDeviceName(raw);

      if (name === null) return;
      expect(Array.from(name).length).toBeLessThanOrEqual(DEVICE_NAME_MAX);
      expect(name).not.toBe("");
      expect(name.trim()).toBe(name);
      expect(name.isWellFormed()).toBe(true);
      expect(name).not.toMatch(/[\p{C}\p{Zl}\p{Zp}\p{Bidi_Control}]|\p{M}{5}/u);
      // Cleaning is settled: a cleaned name is its own name.
      expect(cleanDeviceName(name)).toBe(name);
    }),
    { seed: 952, numRuns: 2_000 }
  );
});
