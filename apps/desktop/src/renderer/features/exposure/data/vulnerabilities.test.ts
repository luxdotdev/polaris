/** Which Vulnerability a route links to: a Route location naming the Service and the route. */
import { Vulnerability, VulnerabilityId, VulnerabilityLocation } from "@polaris/protocol";
import { expect, test } from "bun:test";
import { patchVulnerability } from "../../vulnerabilities/preview/records.ts";
import { exportsVulnerability } from "../preview/fixtures.ts";
import { linkRoutes } from "./vulnerabilities.ts";

const API = { id: "apps/api", name: "api" };

const at = (v: Vulnerability, change: Partial<typeof Vulnerability.Type>) =>
  patchVulnerability(v, change);

test("links by Service name or folder, by `METHOD /path`, never another Service's route", () => {
  const base = exportsVulnerability(0);

  const byFolder = at(base, {
    id: VulnerabilityId.make("V-4"),
    locations: [
      VulnerabilityLocation.cases.Route.make({ service: "apps/api", route: "GET /v1/status" }),
    ],
  });

  const elsewhere = at(base, {
    id: VulnerabilityId.make("V-5"),
    locations: [VulnerabilityLocation.cases.Route.make({ service: "web", route: "GET /healthz" })],
  });

  const links = linkRoutes(API, [base, byFolder, elsewhere]);

  expect([...links.entries()].map(([k, v]) => [k, v.id])).toEqual([
    ["GET /admin/exports/:id", "V-3"],
    ["GET /v1/status", "V-4"],
  ]);
});

test("an open record outranks a fixed one of higher Severity on the same route", () => {
  const open = at(exportsVulnerability(0), { severity: "low" });

  const fixed = at(open, {
    id: VulnerabilityId.make("V-9"),
    severity: "critical",
    status: "fixed",
  });

  expect(linkRoutes(API, [fixed, open]).get("GET /admin/exports/:id")?.id).toBe(
    VulnerabilityId.make("V-3")
  );
});
