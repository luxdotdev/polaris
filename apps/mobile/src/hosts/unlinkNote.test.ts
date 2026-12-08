import { expect, test } from "bun:test";
import { unlinkNote } from "./model.ts";

test("Unlink names the hosts that still trust this iPhone, and says nothing when none do", () => {
  expect(unlinkNote([])).toBeNull();
  expect(unlinkNote(["Pi 4"])).toBe(
    "Pi 4 didn't answer and stayed linked. Retry when online, or unlink in Settings → Devices on your Mac."
  );
});
