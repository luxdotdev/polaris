import { expect, test } from "bun:test";
import { inferredOrigin, serviceOrigin } from "./origin.ts";

const evidence = { frameworks: [], scripts: {}, sources: [], dockerfile: undefined };

test("an origin variable's trailing slashes are trimmed in one pass", () => {
  const value = `http://api.test/${"/".repeat(100_000)}v1//`;
  const started = performance.now();

  expect(serviceOrigin("api", { "api.origin": value }, evidence).origin).toBe(
    `http://api.test/${"/".repeat(100_000)}v1`
  );
  expect(performance.now() - started).toBeLessThan(1_000);
});

test("a Dockerfile of blank lines is read for EXPOSE in one pass", () => {
  const started = performance.now();

  expect(inferredOrigin({ ...evidence, dockerfile: `${"\n".repeat(100_000)}x` })).toBeUndefined();
  expect(inferredOrigin({ ...evidence, dockerfile: "FROM node\n  EXPOSE 8080\n" })).toBe(
    "http://localhost:8080"
  );
  expect(performance.now() - started).toBeLessThan(1_000);
});
