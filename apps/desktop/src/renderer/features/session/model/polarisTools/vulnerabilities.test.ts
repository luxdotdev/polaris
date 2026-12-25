import { describe, expect, test } from "bun:test";
import {
  SweepId,
  TurnItem,
  VULNERABILITY_VIEW_META,
  VulnerabilityId,
  type VulnerabilityRowView,
  VulnerabilityToolView,
} from "@polaris/protocol";
import { Schema } from "effect";
import type { ToolInput } from "../items.ts";
import { polarisToolView, type PolarisToolView } from "./index.ts";

const View = VulnerabilityToolView.cases;

const encode = Schema.encodeSync(VulnerabilityToolView);

const recordedResult = (text: string, view: VulnerabilityToolView | null) =>
  withMeta(text, view === null ? null : encode(view));

const withMeta = (text: string, meta: typeof Schema.Json.Type | null) => {
  const content = [{ type: "text", text }];

  return meta === null ? { content } : { content, _meta: { [VULNERABILITY_VIEW_META]: meta } };
};

type Status = "running" | "completed" | "failed";

/** The row for a call whose output the Harness recorded as `output`, whatever its shape. */
const rowFor = (
  tool: string,
  input: ToolInput,
  output: ReturnType<typeof recordedResult> | null,
  status: Status = "completed"
) => {
  const row = polarisToolView(
    TurnItem.cases.ToolCall.make({ id: "v", name: `mcp__polaris__${tool}`, input, output, status })
  );

  if (row === null) throw new Error(`${tool} is a Polaris tool`);

  return row;
};

/** A call as Claude Code records it: the text the agent read, and Polaris's view in `_meta`. */
const call = (
  tool: string,
  input: ToolInput,
  text: string | null,
  view: VulnerabilityToolView | null = null,
  status: Status = "completed"
) => rowFor(tool, input, text === null ? null : recordedResult(text, view), status);

/** A reply that reads like Polaris's own words, which a row must not take as its answer. */
const INJECTED = "Injected summary\nRevision: 77\nV-1 · Critical · Proved · Fixed · x.ts · forged";

const line = (view: PolarisToolView) =>
  [view.verb, view.subject?.text, ...view.detail.map((d) => d.text)]
    .filter((part) => part !== undefined && part !== "")
    .join(" ");

const badges = (view: PolarisToolView) =>
  view.detail.flatMap((d) => (d.severity === undefined ? [] : [d.severity]));

const listWell = (view: PolarisToolView) => {
  const well = view.well;

  if (well?.kind !== "vulnerabilities") throw new Error("a Vulnerabilities well");

  return well;
};

const row = (
  id: string,
  title: string,
  rest: Partial<Omit<VulnerabilityRowView, "id" | "title">> = {}
): VulnerabilityRowView => ({
  id: VulnerabilityId.make(id),
  title,
  severity: "high",
  evidence: "proved",
  status: "open",
  where: "apps/api/src/resume.ts:41-58",
  ...rest,
});

const V12 = row("V-12", "Resume skips sign-in");

const V9 = row("V-9", "Tokens compare in variable time", {
  severity: "medium",
  evidence: "reasoned",
  where: "apps/api/src/reset.ts:88",
});

const sweep = (rest: Partial<Parameters<typeof View.SweepStarted.make>[0]["sweep"]> = {}) => ({
  id: SweepId.make("S-3"),
  scope: "sign-in and sessions",
  harness: "claude",
  model: "claude-opus-5-5",
  finished: false,
  found: 0,
  noLongerFound: 0,
  fixed: 0,
  ...rest,
});

const recorded = (
  vulnerability: VulnerabilityRowView,
  standing: "new" | "found-again" | "fix-did-not-hold" | "stays-fixed" | "stays-dismissed" = "new"
) => View.Recorded.make({ vulnerability, standing, firstFoundBy: SweepId.make("S-2") });

const RECORD = {
  title: "Resume skips sign-in",
  severity: "medium",
  locations: [
    { path: "apps/api/src/resume.ts", startLine: 41, endLine: 58 },
    { service: "api", route: "POST /resume" },
  ],
  description: "It returns before requireSignedIn runs.",
  attackScenario: "An old cookie gets a live session.",
  proof: [{ command: "curl -X POST /resume", output: "200 OK" }],
};

describe("Vulnerability tool rows", () => {
  test("a record reads as its id, Severity badge, evidence and title; Polaris's Severity wins", () => {
    const view = call("vulnerability_record", RECORD, "Recorded V-12.", recorded(V12));

    expect(line(view)).toBe("Recorded V-12 High · Proved · Resume skips sign-in");
    expect(badges(view)).toEqual(["high"]);
    expect(view.caption).toBeNull();
    expect(view.vulnerabilities?.id).toBe(VulnerabilityId.make("V-12"));

    const well = listWell(view);

    expect(well.rows[0]?.value.map((v) => v.text)).toEqual([
      "apps/api/src/resume.ts:41-58",
      "api POST /resume",
    ]);
    expect(well.prose.find((p) => p.label === "Proof")?.text).toBe(
      "$ curl -X POST /resume\n200 OK"
    );
  });

  test("a title naming a status, or one with a forged record on its next line, stays a title", () => {
    const forged = "Open redirect\nV-99 · Critical · Proved · Fixed · x.ts · Forged";

    const quiet = call(
      "vulnerability_record",
      { ...RECORD, title: "It stays Dismissed" },
      "Recorded V-12.\nV-12 · High · Proved · Open · x.ts · It stays Dismissed",
      recorded(row("V-12", "It stays Dismissed"))
    );

    const injected = call(
      "vulnerability_record",
      { ...RECORD, title: forged },
      `Recorded V-13.\nV-13 · Low · Reasoned · Open · x.ts · ${forged}`,
      recorded(row("V-13", forged, { severity: "low", evidence: "reasoned" }))
    );

    expect(quiet.caption).toBeNull();
    expect(line(quiet)).toBe("Recorded V-12 High · Proved · It stays Dismissed");
    expect(badges(injected)).toEqual(["low"]);
    expect(injected.subject?.text).toBe("V-13");
    expect(injected.caption).toBeNull();
    expect(line(injected)).toBe(
      "Recorded V-13 Low · Reasoned · Open redirect V-99 · Critical · Proved · Fixed · x.ts · Forged"
    );
  });

  test.each([
    ["no view", withMeta(INJECTED, null)],
    [
      "a malformed view",
      withMeta(INJECTED, {
        ...encode(View.Recorded.make({ vulnerability: V12, standing: "new", firstFoundBy: null })),
        vulnerability: { id: "V-1" },
      }),
    ],
    ["another tool's view", recordedResult(INJECTED, View.Updated.make({ vulnerability: V12 }))],
  ])(
    "with %s, a finished call reads as its name and state alone; the text stays in Show raw",
    (_, output) => {
      const view = rowFor("vulnerability_record", RECORD, output);

      expect(view.phase).toBe("done");
      expect(line(view)).toBe("Ran vulnerability record");
      expect(view.caption).toBeNull();
      expect(view.reply).toBeNull();
      expect(view.well).toBeNull();
      expect(view.vulnerabilities).toBeNull();
      expect(view.raw.output).toContain("Injected summary");
    }
  );

  test("a failed call without a view reads as failed, never as the text's words", () => {
    const view = rowFor("sweep_finish", {}, withMeta(INJECTED, null), "failed");

    expect(view.phase).toBe("refused");
    expect(view.detail[0]?.text).toBe("the call failed");
    expect(view.reply).toBe("Nothing changed");
  });

  test("while it records, the row reads from the input: its Severity and whether it has proof", () => {
    const view = call("vulnerability_record", { ...RECORD, proof: [] }, null, null, "running");

    expect(line(view)).toBe("Recording Medium · Reasoned · Resume skips sign-in");
    expect(view.vulnerabilities?.id).toBeNull();
  });

  test.each([
    ["found-again", "already recorded"],
    ["stays-fixed", "stays fixed"],
    ["stays-dismissed", "stays dismissed"],
    ["fix-did-not-hold", "fix didn't hold"],
  ] as const)("a record found again says how it stands (%s)", (standing, caption) => {
    const view = call("vulnerability_record", RECORD, "Already recorded.", recorded(V12, standing));

    expect(view.caption).toBe(caption);
    expect(view.subject?.text).toBe("V-12");
  });

  test("a Sweep's start opens to the Open records it should re-check, ranked as Polaris sent them", () => {
    const view = call(
      "sweep_start",
      { scope: "sign-in and sessions" },
      "Sweep S-3 started.",
      View.SweepStarted.make({ sweep: sweep(), open: [V12, V9], openTotal: 2 })
    );

    expect(line(view)).toBe("Started sweep sign-in and sessions");
    expect(view.caption).toBe("2 open vulnerabilities to re-check");

    const well = listWell(view);

    expect(well.rows.map((r) => [r.label, r.value[0]?.text, r.value[0]?.hue])).toEqual([
      ["Sweep", "S-3", undefined],
      ["Runs on", "Claude Code · claude-opus-5-5", "claude"],
    ]);
    expect(well.lines.map((l) => [l.id, l.severity, l.title])).toEqual([
      ["V-12", "high", "Resume skips sign-in"],
      ["V-9", "medium", "Tokens compare in variable time"],
    ]);
    expect(well.more).toBeNull();
  });

  test("a well shows at most 50 records and says how many more, including any Polaris didn't send", () => {
    const many = Array.from({ length: 51 }, (_, i) => row(`V-${i + 1}`, `Flaw ${i + 1}`));

    const listed = View.Listed.make({
      status: "all",
      vulnerabilities: many.slice(0, 50),
      total: 120,
      sweeps: [],
      sweepsTotal: 0,
    });

    const sent = call("vulnerabilities", { status: "all" }, "120 Vulnerabilities.", listed);

    // A view past the bound the Daemon cuts to is no view: the row reads as the call alone.
    const oversize = rowFor(
      "vulnerabilities",
      { status: "all" },
      withMeta("120 Vulnerabilities.", {
        ...encode(listed),
        vulnerabilities: many.map((v) => ({ ...v })),
      })
    );

    expect(listWell(sent).lines).toHaveLength(50);
    expect(listWell(sent).lines.at(-1)?.id).toBe(VulnerabilityId.make("V-50"));
    expect(listWell(sent).more).toBe("… and 70 more");
    expect(line(oversize)).toBe("Ran vulnerabilities");
    expect(oversize.well).toBeNull();
  });

  test("long text in a well is cut to its first 40 lines, saying how many more Show raw has", () => {
    const description = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");

    const view = call(
      "vulnerability_record",
      { ...RECORD, description },
      "Recorded.",
      recorded(V12)
    );

    const text = listWell(view).prose.find((p) => p.label === "Description")?.text ?? "";

    expect(text.split("\n")).toHaveLength(41);
    expect(text.endsWith("… and 60 more lines; Show raw has them")).toBe(true);
    expect(view.raw.input).toContain("line 100");
  });

  test.each([
    [
      {
        id: "V-9",
        proposeDismissal: { reason: "false-positive", note: "timingSafeEqual since 2f1c9e0" },
      },
      View.Updated.make({ vulnerability: V9 }),
      "Proposed dismissing V-9 Medium · False positive",
      "you or the lead decides",
    ],
    [
      { id: "V-9", fix: { commit: "8a3af082d1c4", note: "constant-time compare" } },
      View.Updated.make({ vulnerability: V9 }),
      "Recorded a fix for V-9 Medium · 8a3af08",
      "open until confirmed",
    ],
    [
      { id: "V-9", proof: [{ test: "reset.test.ts" }], commits: ["8a3af08", "3c025a1"] },
      View.Updated.make({ vulnerability: V9 }),
      "Updated V-9 Medium · added proof, 2 commits",
      null,
    ],
    [
      { id: "V-12", duplicateOf: "V-9" },
      View.Merged.make({ from: VulnerabilityId.make("V-12"), into: V9 }),
      "Merged V-12 into V-9 Medium",
      null,
    ],
  ])("an update reads as what it did (%j)", (input, result, expected, caption) => {
    // vulnerability_record { id, … } is the update since ENG-1237; older calls keep their name.
    for (const name of ["vulnerability_update", "vulnerability_record"]) {
      const view = call(name, input, "Updated.", result);

      expect([name, line(view)]).toEqual([name, expected]);
      expect(view.caption).toBe(caption);
      expect(view.vulnerabilities?.id).toBe(VulnerabilityId.make("V-9"));
    }
  });

  test("a Lead's dismissal reads as what it did, opening to its note and the record (ENG-1641)", () => {
    const input = { id: "V-9", reason: "false-positive", note: "timingSafeEqual since 2f1c9e0" };

    const dismissed = View.LeadDismissed.make({
      vulnerability: { ...V9, status: "dismissed" },
      reason: "False positive",
      note: "timingSafeEqual since 2f1c9e0",
    });

    const view = call("vulnerability_dismiss", input, "V-9: Dismissed.", dismissed);

    expect(line(view)).toBe("Dismissed V-9 Medium · False positive");
    expect(view.caption).toBeNull();
    expect(view.vulnerabilities?.id).toBe(VulnerabilityId.make("V-9"));
    expect(listWell(view).prose).toMatchObject([
      { label: "Note", text: "timingSafeEqual since 2f1c9e0" },
    ]);
    expect(listWell(view).lines.map((l) => l.id)).toEqual(["V-9"]);
  });

  test("a Lead's agreement reads as one, never as a dismissal (ENG-1806)", () => {
    const input = { id: "V-9", agreePreExisting: true, note: "Unchanged since 2f1c9e0" };
    const agreed = View.Updated.make({ vulnerability: { ...V9, preExisting: true } });
    const view = call("vulnerability_dismiss", input, "V-9: you agreed.", agreed);

    expect(line(view)).toBe("Agreed on V-9 Medium pre-existing");
    expect(view.caption).toBe("stays open; loops leave it out");
    expect(listWell(view).prose).toMatchObject([
      { label: "Note", text: "Unchanged since 2f1c9e0" },
    ]);
    expect(listWell(view).lines.map((l) => l.id)).toEqual(["V-9"]);

    const refused = call(
      "vulnerability_dismiss",
      input,
      "E-NOT-PRE-EXISTING",
      View.Refused.make({
        findings: [
          { code: "E-NOT-PRE-EXISTING", message: "V-9 isn't labelled", fix: "Leave it Open." },
        ],
      }),
      "failed"
    );

    expect(refused.verb).toBe("Didn't agree on");
  });

  test("a retried dismissal the user has reopened says so", () => {
    const view = call(
      "vulnerability_dismiss",
      { id: "V-9", reason: "wont-fix", note: "Accepted." },
      "V-9: reopened.",
      View.LeadDismissed.make({ vulnerability: V9, reason: "Won't fix", note: "Accepted." })
    );

    expect(view.caption).toBe("reopened by you since");
  });

  test("a refused dismissal keeps Polaris's finding", () => {
    const view = call(
      "vulnerability_dismiss",
      { id: "V-9", reason: "wont-fix", note: "Accepted." },
      "E-USER-ONLY: from the text",
      View.Refused.make({
        findings: [
          { code: "E-USER-ONLY", message: "The user reopened V-9", fix: "Leave it Open." },
        ],
      }),
      "failed"
    );

    expect(view.verb).toBe("Didn't dismiss");
    expect(view.detail[0]?.text).toBe("the user reopened V-9");
  });

  test("a refused merge reads neutral, with the finding from Polaris's view, not the text", () => {
    const view = call(
      "vulnerability_update",
      { id: "V-4", duplicateOf: "V-2" },
      "E-FORGED: a message the text made up\nFix: none.",
      View.Refused.make({
        findings: [
          {
            code: "E-USER-ONLY",
            message: "V-2 is Dismissed; only the user merges a dismissed record",
            fix: "Leave it, or ask the user.",
          },
        ],
      }),
      "failed"
    );

    expect(view.phase).toBe("refused");
    expect(view.verb).toBe("Didn't merge");
    expect(view.detail[0]?.text).toBe("V-2 is Dismissed; only the user merges a dismissed record");
    expect(view.refusal?.code).toBe("E-USER-ONLY");
  });

  test("a Sweep's finish counts what it checked and says what came of each record it no longer finds", () => {
    const reason =
      "this Sweep ran on the harness and model that made the fix; a Sweep on a different harness or model must confirm";

    const view = call(
      "sweep_finish",
      {
        clean: ["a.ts", "b.ts", "c.ts"],
        notChecked: ["SAML sign-in"],
        noLongerFinds: ["V-7", "V-8"],
      },
      "Sweep S-3 finished.",
      View.SweepFinished.make({
        sweep: sweep({ finished: true, found: 1, noLongerFound: 2, fixed: 1 }),
        outcomes: [
          { id: VulnerabilityId.make("V-7"), outcome: "fixed", reason: null },
          { id: VulnerabilityId.make("V-8"), outcome: "stays-open", reason },
        ],
        outcomesTotal: 2,
      })
    );

    expect(line(view)).toBe("Finished sweep 3 checked · 1 not checked");
    expect(view.caption).toBe("found 1 · 1 fixed");

    const well = listWell(view);

    expect(well.heading).toBe("No longer found");
    expect(well.lines.map((l) => [l.id, l.title, l.note[0]?.text])).toEqual([
      ["V-7", "fixed, confirmed by this sweep", undefined],
      ["V-8", "stays open", reason],
    ]);
    expect(well.prose.map((p) => [p.label, p.text])).toEqual([
      ["Checked", "a.ts\nb.ts\nc.ts"],
      ["Not checked", "SAML sign-in"],
    ]);
  });

  test("reading the list counts what matched; reading one opens it in full", () => {
    const list = call(
      "vulnerabilities",
      { status: "open" },
      "2 open Vulnerabilities.",
      View.Listed.make({
        status: "open",
        vulnerabilities: [V12, V9],
        total: 2,
        sweeps: [sweep({ finished: true, found: 1, fixed: 1 })],
        sweepsTotal: 1,
      })
    );

    expect(line(list)).toBe("Read vulnerabilities open");
    expect(list.caption).toBe("2 open");
    expect(listWell(list).lines.map((l) => l.id)).toEqual(["V-12", "V-9"]);

    const one = call(
      "vulnerabilities",
      { id: "V-12" },
      "V-12 · High · Proved · Open",
      View.Detail.make({
        vulnerability: V12,
        fields: [{ label: "Proof", text: "$ curl -X POST /resume\n200 OK" }],
      })
    );

    expect(line(one)).toBe("Read V-12 High · Resume skips sign-in");
    expect(listWell(one).prose).toEqual([
      { label: "Proof", text: "$ curl -X POST /resume\n200 OK", mono: true },
    ]);
    expect(listWell(one).rows[0]?.value[0]?.text).toBe("Proved · open");
    expect(one.reply).toBeNull();
    expect(one.vulnerabilities?.id).toBe(VulnerabilityId.make("V-12"));
  });

  test("a listing that matches nothing says so", () => {
    const view = call(
      "vulnerabilities",
      { status: "dismissed" },
      "No dismissed Vulnerabilities.",
      View.Listed.make({
        status: "dismissed",
        vulnerabilities: [],
        total: 0,
        sweeps: [],
        sweepsTotal: 0,
      })
    );

    expect(view.caption).toBe("none match");
  });

  test("a Sweep read by id names it", () => {
    const view = call(
      "vulnerabilities",
      { sweep: "S-3" },
      "S-3 · sign-in",
      View.SweepDetail.make({
        sweep: sweep({ finished: true }),
        fields: [{ label: "Not checked", text: "SAML sign-in" }],
      })
    );

    expect(line(view)).toBe("Read sweep S-3");
    expect(listWell(view).prose).toEqual([
      { label: "Not checked", text: "SAML sign-in", mono: true },
    ]);
  });
});
