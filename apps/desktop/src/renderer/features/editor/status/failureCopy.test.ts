import { expect, test } from "bun:test";
import { failureReason } from "./failureCopy.ts";

test("capacity refusal says too many language servers are running on the host", () => {
  expect(failureReason("process-limit", "This Mac")).toBe(
    "Too many language servers are running on This Mac."
  );
  expect(failureReason("process-limit", "Pi")).toBe("Too many language servers are running on Pi.");
  expect(failureReason("queue-full", "This Mac")).toBe(
    "Language tools are busy. Try again in a moment."
  );
});
