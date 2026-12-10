import { expect, test } from "bun:test";
import {
  SHELL_ACCEPT_INTRODUCER,
  SHELL_ACCEPT_MAX_LENGTH,
  SHELL_ACCEPT_MAX_TEXT_BYTES,
  SHELL_ACCEPT_TERMINATOR,
  announcesShellAccept,
  applyShellAcceptRequest,
  authenticateShellPayload,
  decodeShellAcceptRequest,
  encodeShellAcceptRequest,
} from "./shellIntegration.ts";

const nonce = "0123456789abcdef0123456789abcdef";

const tag = `;polaris-nonce=${nonce}`;

test.each(["D;42", "file://host/a%3Bb", "buffer;0;"])(
  "authenticates %s without altering its fields",
  (payload) => {
    expect(authenticateShellPayload(payload + tag, nonce)).toBe(payload);
  }
);

test.each(["A", "A;polaris-nonce=" + "0".repeat(32), `A${tag};extra`, `A${tag}${tag}`])(
  "ignores unauthenticated or ambiguous OSC payload %s",
  (payload) => expect(authenticateShellPayload(payload, nonce)).toBeNull()
);

test("never accepts a payload without a valid nonce from the Daemon", () => {
  expect(authenticateShellPayload(`A${tag}`, undefined)).toBeNull();
  expect(authenticateShellPayload("A;polaris-nonce=", "")).toBeNull();
});

const request = { expected: "git chec", replacement: "git checkout", separator: true };

const fromHex = (hex: string) =>
  hex.replaceAll(/[a-f]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x27));

const toHex = (text: string) => Buffer.from(text).toString("hex");

/** Builds a request from raw fields, so the decoder is tested against bytes the encoder never makes. */
const raw = (fields: {
  version?: string;
  flags?: string;
  nonce?: string;
  length?: string;
  expected?: string;
  replacement?: string;
}) =>
  SHELL_ACCEPT_INTRODUCER +
  fromHex(
    (fields.version ?? "01") +
      (fields.flags ?? "00") +
      (fields.nonce ?? nonce) +
      (fields.length ?? "0001") +
      (fields.expected ?? toHex("a")) +
      (fields.replacement ?? toHex("b"))
  ) +
  SHELL_ACCEPT_TERMINATOR;

test("an accept request is the documented bytes", () => {
  expect(
    encodeShellAcceptRequest({ expected: "l", replacement: "ls", separator: true }, nonce)
  ).toBe("\u001B[=6973;01010123456789:;<=>?0123456789:;<=>?00016<6<73_");
});

test.each([
  request,
  { expected: "cd ~/Do", replacement: "cd ~/Documents/", separator: false },
  { expected: "echo héllo wör", replacement: "echo héllo wörld 🌍", separator: true },
  {
    expected: "git  commit -m 'a;b' --am",
    replacement: "git  commit -m 'a;b' --amend",
    separator: false,
  },
])("round-trips $replacement", (value) => {
  const sequence = encodeShellAcceptRequest(value, nonce);

  expect(sequence?.slice(1)).toMatch(/^\[=6973;[0-9:;<=>?]+_$/);
  expect(decodeShellAcceptRequest(sequence ?? "", nonce)).toEqual(value);
});

test.each([
  ["an empty expected text", { ...request, expected: "" }],
  ["an empty replacement", { ...request, replacement: "" }],
  ["a newline", { ...request, replacement: "git checkout\n" }],
  ["an escape", { ...request, replacement: "git \u001B[2Jcheckout" }],
  ["a C1 control", { ...request, expected: "git\u009Bchec" }],
  ["a line separator", { ...request, replacement: "git checkout" }],
  ["a lone surrogate", { ...request, replacement: "git \uD83C" }],
  ["text over the cap", { ...request, replacement: "x".repeat(SHELL_ACCEPT_MAX_TEXT_BYTES) }],
])("refuses to encode %s", (_name, value) => {
  expect(encodeShellAcceptRequest(value, nonce)).toBeNull();
});

test("refuses to encode without a well-formed nonce", () => {
  expect(encodeShellAcceptRequest(request, "0123")).toBeNull();
  expect(encodeShellAcceptRequest(request, nonce.toUpperCase())).toBeNull();
});

test("the largest request fits the cap and one more byte does not", () => {
  const largest = {
    expected: "a",
    replacement: "é".repeat((SHELL_ACCEPT_MAX_TEXT_BYTES - 1) / 2),
    separator: false,
  };

  const sequence = encodeShellAcceptRequest(largest, nonce) ?? "";

  // Bytes take two characters each, so the largest request is one under the even cap.
  expect(sequence).toHaveLength(SHELL_ACCEPT_MAX_LENGTH - 1);
  expect(decodeShellAcceptRequest(sequence, nonce)).toEqual(largest);
  expect(encodeShellAcceptRequest({ ...largest, expected: "ab" }, nonce)).toBeNull();
  expect(
    decodeShellAcceptRequest(
      raw({ replacement: toHex("b".repeat(SHELL_ACCEPT_MAX_TEXT_BYTES)) }),
      nonce
    )
  ).toBeNull();
});

test("only the Terminal's own nonce decodes a request", () => {
  const sequence = encodeShellAcceptRequest(request, nonce) ?? "";

  expect(decodeShellAcceptRequest(sequence, "f".repeat(32))).toBeNull();
  expect(decodeShellAcceptRequest(sequence, undefined)).toBeNull();
  expect(decodeShellAcceptRequest(sequence, "")).toBeNull();
});

test("the decoder accepts the raw form the cases below vary", () => {
  expect(decodeShellAcceptRequest(raw({}), nonce)).toEqual({
    expected: "a",
    replacement: "b",
    separator: false,
  });
});

test.each([
  ["another version", raw({ version: "02" })],
  ["an unknown flag", raw({ flags: "02" })],
  ["a run-the-line flag", raw({ flags: "81" })],
  ["an expected length past the end", raw({ length: "0003" })],
  ["an expected length that leaves no replacement", raw({ length: "0002" })],
  ["a zero expected length", raw({ length: "0000" })],
  ["invalid UTF-8", raw({ replacement: "ff" })],
  ["overlong UTF-8", raw({ replacement: "c0af" })],
  [
    "a UTF-8 sequence split across the fields",
    raw({ length: "0001", expected: "c3", replacement: "a9" }),
  ],
  ["a carriage return in the replacement", raw({ replacement: toHex("b\r") })],
  ["a NUL in the expected text", raw({ length: "0002", expected: "6100" })],
  [
    "a header cut short",
    SHELL_ACCEPT_INTRODUCER + fromHex("0100" + nonce) + SHELL_ACCEPT_TERMINATOR,
  ],
  ["an odd number of body characters", raw({}).replace(/_$/, "0_")],
  ["plain hex in the body", raw({}).replace(/6162_$/, "6a62_")],
  ["a missing terminator", raw({}).slice(0, -1)],
  ["another final byte", raw({}).replace(/_$/, "~")],
  ["a byte after the terminator", `${raw({})}\r`],
  ["a byte before the introducer", `a${raw({})}`],
  ["two requests", raw({}) + raw({})],
  ["another private marker", raw({}).replace("[=", "[?")],
  ["an empty body", SHELL_ACCEPT_INTRODUCER + SHELL_ACCEPT_TERMINATOR],
])("the decoder rejects %s", (_name, sequence) => {
  expect(decodeShellAcceptRequest(sequence, nonce)).toBeNull();
});

test.each([
  ["replaces the expected text at the end of the line", "git chec", "", "git checkout ", ""],
  ["keeps the text before the expected text", "sudo git chec", "", "sudo git checkout ", ""],
  ["keeps the text after the cursor", "git chec", "main", "git checkout ", "main"],
  ["moves over a space already after the cursor", "git chec", " main", "git checkout ", "main"],
])("apply %s", (_name, before, after, newBefore, newAfter) => {
  expect(applyShellAcceptRequest(request, { before, after })).toEqual({
    before: newBefore,
    after: newAfter,
  });
});

test("apply without the separator flag adds no space", () => {
  expect(
    applyShellAcceptRequest({ ...request, separator: false }, { before: "git chec", after: " x" })
  ).toEqual({
    before: "git checkout",
    after: " x",
  });
});

test.each([
  ["the user typed on", "git check"],
  ["the user deleted a character", "git che"],
  ["history replaced the line", "ls -la"],
  ["the line is empty", ""],
  ["the case differs", "GIT chec"],
  ["a trailing space was added", "git chec "],
])("apply does nothing when %s", (_name, before) => {
  expect(applyShellAcceptRequest(request, { before, after: "" })).toBeNull();
});

test("apply does nothing when the expected text is only after the cursor", () => {
  expect(applyShellAcceptRequest(request, { before: "", after: "git chec" })).toBeNull();
});

test("only this version's announcement enables accept requests", () => {
  expect(announcesShellAccept(authenticateShellPayload(`accept;1${tag}`, nonce) ?? "")).toBe(true);
  expect(announcesShellAccept("accept;2")).toBe(false);
  expect(announcesShellAccept("accept;1;x")).toBe(false);
  expect(announcesShellAccept("buffer;0;")).toBe(false);
});
