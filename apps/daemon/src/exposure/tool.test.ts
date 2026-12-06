import { expect, test } from "bun:test";
import type { ExposureRoute, ExposureService } from "@polaris/protocol";
import { exposureText } from "./tool.ts";

const service = (incomplete: ExposureService["incomplete"]): ExposureService => ({
  id: "apps/api",
  name: "api",
  kind: "api",
  frameworks: ["express"],
  dockerfile: null,
  origin: "http://localhost:4000",
  originSource: "inferred",
  originVariable: "api.origin",
  routes: [],
  incomplete,
  probedAt: null,
});

test("the tool says when a scan stopped early, for the checkout and for each Service", () => {
  const lines = exposureText([service(["sources", "listing"])], true);

  expect(lines[1]).toStartWith("Warning: the checkout has more than 30000 files");
  expect(lines).toContain(
    "  (routes may be missing: more than 4000 source files; the checkout listing stopped first)"
  );
});

test("a complete scan carries no warning", () => {
  expect(exposureText([service([])], false).join("\n")).not.toContain("may be missing");
});

const route = (index: number, signIn: ExposureRoute["signIn"]): ExposureRoute => ({
  method: "GET",
  path: `/v1/resource-${index}/${"segment/".repeat(10)}`,
  signIn,
  reason: signIn === "required" ? "requireSession() in middleware/auth.ts" : "no guard found",
  handler: { file: `src/routes/resource-${index}.ts`, line: 12 },
  probe: null,
});

test("exposure leads with a summary, lists public and unclear routes first, and caps at 16,000 characters (ENG-1238)", () => {
  const routes = [
    ...Array.from({ length: 480 }, (_, i) => route(i, "required")),
    route(900, "unclear"),
    route(901, "public"),
  ];

  const services = ["apps/api", "apps/admin"].map((id) => ({ ...service([]), id, routes }));
  const lines = exposureText(services, false);
  const text = lines.join("\n");

  expect(lines[0]).toBe("2 Services · 964 routes · 2 public, 2 unclear");
  expect(text.length).toBeLessThanOrEqual(16_000);
  expect(lines[2]).toContain("/v1/resource-901/");
  expect(lines[3]).toContain("/v1/resource-900/");
  expect(lines.at(-1)).toMatch(/^\d+ routes not shown; pass service to read one\.$/);

  const shown = lines.filter((line) => line.startsWith("  GET ")).length;
  expect(lines.at(-1)).toStartWith(`${964 - shown} routes not shown`);
});
