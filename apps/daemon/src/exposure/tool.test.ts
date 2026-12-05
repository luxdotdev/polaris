import { expect, test } from "bun:test";
import type { ExposureService } from "@polaris/protocol";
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

  expect(lines[0]).toStartWith("Warning: the checkout has more than 30000 files");
  expect(lines).toContain(
    "  (routes may be missing: more than 4000 source files; the checkout listing stopped first)"
  );
});

test("a complete scan carries no warning", () => {
  expect(exposureText([service([])], false).join("\n")).not.toContain("may be missing");
});
