import { expect, test } from "bun:test";
import { CALL_BURST, rateLimiter } from "./rate.ts";

test("an agent gets a burst of 20, then one call a second, apart from other agents", () => {
  let now = 0;
  const allow = rateLimiter(() => now);

  for (let i = 0; i < CALL_BURST; i++) expect(allow("p", "claude")).toBe(true);
  expect(allow("p", "claude")).toBe(false);
  expect(allow("p", "other-agent")).toBe(true);

  now += 1_000;
  expect(allow("p", "claude")).toBe(true);
  expect(allow("p", "claude")).toBe(false);
});
