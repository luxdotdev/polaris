import { expect, test } from "bun:test";
import { authenticateShellPayload } from "./shellIntegration.ts";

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
