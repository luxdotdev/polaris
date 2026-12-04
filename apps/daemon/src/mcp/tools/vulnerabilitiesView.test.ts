import { expect, test } from "bun:test";
import {
  SessionId,
  SweepCredit,
  SweepId,
  VIEW_MAX_ENTRIES,
  VIEW_MAX_TEXT,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityFix,
  VulnerabilityId,
  VulnerabilityLink,
  VulnerabilityLocation,
  VULNERABILITY_VIEW_META,
  VulnerabilityToolView,
  WorkspaceId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { detailFields, rowView, withView } from "./vulnerabilitiesView.ts";

const AT = "2026-12-04T10:00:00.000Z";

const many = <A>(count: number, make: (i: number) => A) =>
  Array.from({ length: count }, (_, i) => make(i));

/** A record no agent should manage to write, with every list and text far past the view's bounds. */
const huge = new Vulnerability({
  id: VulnerabilityId.make("V-1"),
  workspaceId: WorkspaceId.make("w1"),
  title: "t".repeat(10_000),
  severity: "high",
  locations: many(20, (i) =>
    VulnerabilityLocation.cases.Code.make({ path: `src/${"p".repeat(200)}${i}.ts`, lines: null })
  ),
  description: "d".repeat(50_000),
  attackScenario: "a".repeat(50_000),
  suggestedFix: null,
  evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
  cwe: null,
  status: "open",
  dismissal: null,
  proposedDismissal: null,
  fingerprints: [],
  credits: many(
    1_000,
    (i) => new SweepCredit({ sweepId: SweepId.make(`S-${i + 1}`), severity: "high", at: AT })
  ),
  fixes: many(
    1_000,
    (i) =>
      new VulnerabilityFix({
        sessionId: SessionId.make(`s-${i}`),
        harness: "claude",
        model: null,
        commit: null,
        note: "n".repeat(8_000),
        afterSweep: i,
        at: AT,
      })
  ),
  fixedBy: null,
  links: many(1_000, (i) => VulnerabilityLink.cases.Commit.make({ sha: `abcdef${i}0` })),
  mergedInto: null,
  merged: many(1_000, (i) => VulnerabilityId.make(`V-${i + 2}`)),
  recordedAt: AT,
  updatedAt: AT,
});

test("a record far past every bound gives a view within them, saying how much it left out", () => {
  const result = withView(
    { content: [{ type: "text", text: "V-1" }] },
    VulnerabilityToolView.cases.Detail.make({
      vulnerability: rowView(huge),
      fields: detailFields(huge),
    })
  );

  const encoded = result._meta?.[VULNERABILITY_VIEW_META];

  // The renderer's decode enforces the same bounds the Daemon cut to.
  const view = Schema.decodeUnknownSync(VulnerabilityToolView)(encoded);

  if (!VulnerabilityToolView.guards.Detail(view)) throw new Error(view._tag);

  const field = (label: string) => view.fields.find((f) => f.label === label)?.text ?? "";

  expect(JSON.stringify(encoded).length).toBeLessThan(VIEW_MAX_ENTRIES * VIEW_MAX_TEXT);
  expect(view.vulnerability.title).toHaveLength(VIEW_MAX_TEXT);
  expect(view.fields.every((f) => f.text.length <= VIEW_MAX_TEXT)).toBe(true);
  expect(field("Fixes").endsWith("… and 999 more")).toBe(true);
  expect(field("Merged here").split("\n")).toHaveLength(VIEW_MAX_ENTRIES + 1);
  expect(field("Merged here").endsWith("… and 950 more")).toBe(true);
  expect(field("Found by").endsWith("more")).toBe(true);
  expect(field("Links").endsWith("more")).toBe(true);
  expect(field("Description")).toHaveLength(VIEW_MAX_TEXT);
});

test("a view past its bounds doesn't decode, so a Client never renders one", () => {
  const row = rowView(huge);

  const listed = VulnerabilityToolView.cases.Listed.make({
    status: "all",
    vulnerabilities: [row],
    total: 1,
    sweeps: [],
    sweepsTotal: 0,
  });

  const detail = VulnerabilityToolView.cases.Detail.make({ vulnerability: row, fields: [] });
  const oversize = { ...listed, vulnerabilities: many(VIEW_MAX_ENTRIES + 1, () => row) };
  const longTitle = { ...detail, vulnerability: { ...row, title: "t".repeat(VIEW_MAX_TEXT + 1) } };

  expect(Schema.is(VulnerabilityToolView)(oversize)).toBe(false);
  expect(Schema.is(VulnerabilityToolView)(longTitle)).toBe(false);
});
