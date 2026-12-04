import { describe, expect, test } from "bun:test";
import { TurnItem } from "@polaris/protocol";
import type { ToolInput } from "../items.ts";
import { polarisToolView, type PolarisToolView } from "./index.ts";

/** A call as Claude Code passes it, with the Daemon's reply in its own words. */
const call = (
  tool: string,
  input: ToolInput,
  output: string | null,
  status: "running" | "completed" = "completed"
) => {
  const view = polarisToolView(
    TurnItem.cases.ToolCall.make({ id: "v", name: `mcp__polaris__${tool}`, input, output, status })
  );

  if (view === null) throw new Error(`${tool} is a Polaris tool`);

  return view;
};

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

const reply = (...lines: ReadonlyArray<string>) => [...lines, "Next: Continue."].join("\n");

const V12 =
  "V-12 · High · Proved · Open · apps/api/src/resume.ts:41-58 · Resume skips sign-in · after a revoke";

const V9 =
  "V-9 · Medium · Reasoned · Open · apps/api/src/reset.ts:88 · Tokens compare in variable time";

const RECORD = {
  title: "Resume skips sign-in · after a revoke",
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
  test("a record reads as its id, Severity badge, evidence and title; the reply's Severity wins", () => {
    const view = call("vulnerability_record", RECORD, reply("Recorded V-12.", V12));

    expect(line(view)).toBe("Recorded V-12 High · Proved · Resume skips sign-in · after a revoke");
    expect(badges(view)).toEqual(["high"]);
    expect(view.caption).toBeNull();
    expect(view.vulnerabilities).toEqual({ id: "V-12" });

    const well = listWell(view);

    expect(well.rows[0]?.value.map((v) => v.text)).toEqual([
      "apps/api/src/resume.ts:41-58",
      "api POST /resume",
    ]);
    expect(well.prose.find((row) => row.label === "Proof")?.text).toBe(
      "$ curl -X POST /resume\n200 OK"
    );
  });

  test("while it records, the row reads from the input: its Severity and whether it has proof", () => {
    const view = call("vulnerability_record", { ...RECORD, proof: [] }, null, "running");

    expect(line(view)).toBe("Recording Medium · Reasoned · Resume skips sign-in · after a revoke");
    expect(view.vulnerabilities).toEqual({ id: null });
  });

  test.each([
    [
      "Already recorded as V-12, first found by Sweep S-2; your Sweep is credited too.",
      [],
      "already recorded",
    ],
    [
      "Already recorded as V-12, first found by Sweep S-2; your Sweep is credited too.",
      ["It stays Fixed: Sweep S-4 confirmed its fix after your Sweep started."],
      "stays fixed",
    ],
    [
      "Already recorded as V-12, first found by Sweep S-2; your Sweep is credited too.",
      ["Dismissed by the user as False positive. It stays Dismissed; your Sweep is credited."],
      "stays dismissed",
    ],
    [
      "Recorded V-12.",
      [
        "A fix was recorded for it before; finding it again means that fix did not hold. It is Open.",
      ],
      "fix didn't hold",
    ],
  ])("a record found again says how it stands, folded (%s %j)", (summary, standing, caption) => {
    const view = call("vulnerability_record", RECORD, reply(summary, V12, ...standing));

    expect(view.caption).toBe(caption);
    expect(view.subject?.text).toBe("V-12");
  });

  test("a Sweep's start opens to the Open records it should re-check, ranked as Polaris sent them", () => {
    const view = call(
      "sweep_start",
      { scope: "sign-in and sessions" },
      reply(
        "Sweep S-3 started on sign-in and sessions (claude · claude-opus-5-5).",
        "Open Vulnerabilities in this workspace (2); re-check the ones in your scope:",
        V12,
        V9
      )
    );

    expect(line(view)).toBe("Started sweep sign-in and sessions");
    expect(view.caption).toBe("2 open vulnerabilities to re-check");

    const well = listWell(view);

    expect(well.rows.map((row) => [row.label, row.value[0]?.text, row.value[0]?.hue])).toEqual([
      ["Sweep", "S-3", undefined],
      ["Runs on", "Claude Code · claude-opus-5-5", "claude"],
    ]);
    expect(well.lines.map((l) => [l.id, l.severity, l.title])).toEqual([
      ["V-12", "high", "Resume skips sign-in · after a revoke"],
      ["V-9", "medium", "Tokens compare in variable time"],
    ]);
  });

  test("a Sweep with nothing Open to re-check has no caption", () => {
    const view = call(
      "sweep_start",
      { scope: "apps/api" },
      reply(
        "Sweep S-1 started on apps/api (codex · gpt-5.5).",
        "No Open Vulnerabilities are recorded in this workspace."
      )
    );

    expect(view.caption).toBeNull();
    expect(listWell(view).lines).toEqual([]);
  });

  test.each([
    [
      {
        id: "V-9",
        proposeDismissal: { reason: "false-positive", note: "timingSafeEqual since 2f1c9e0" },
      },
      "Updated V-9.",
      "Proposed dismissing V-9 Medium · False positive",
      "you decide",
    ],
    [
      { id: "V-9", fix: { commit: "8a3af082d1c4", note: "constant-time compare" } },
      "Updated V-9.",
      "Recorded a fix for V-9 Medium · 8a3af08",
      "open until confirmed",
    ],
    [
      { id: "V-9", proof: [{ test: "reset.test.ts" }], commits: ["8a3af08", "3c025a1"] },
      "Updated V-9.",
      "Updated V-9 Medium · added proof, 2 commits",
      null,
    ],
    [
      { id: "V-12", duplicateOf: "V-9" },
      "Merged V-12 into V-9.",
      "Merged V-12 into V-9 Medium",
      null,
    ],
  ])("an update reads as what it did (%j)", (input, summary, expected, caption) => {
    const view = call("vulnerability_update", input, reply(summary, V9));

    expect(line(view)).toBe(expected);
    expect(view.caption).toBe(caption);
    expect(view.vulnerabilities).toEqual({ id: "V-9" });
  });

  test("a refused merge reads neutral, with Polaris's finding", () => {
    const view = call(
      "vulnerability_update",
      { id: "V-4", duplicateOf: "V-2" },
      "E-USER-ONLY: V-2 is Dismissed; only the user merges a dismissed record\nFix: Leave it, or ask the user.\nNext: Apply these fixes and retry."
    );

    expect(view.phase).toBe("refused");
    expect(view.verb).toBe("Didn't merge");
    expect(view.detail[0]?.text).toBe("V-2 is Dismissed; only the user merges a dismissed record");
    expect(view.refusal?.code).toBe("E-USER-ONLY");
  });

  test("a Sweep's finish counts what it checked and says what came of each record it no longer finds", () => {
    const view = call(
      "sweep_finish",
      {
        clean: ["a.ts", "b.ts", "c.ts"],
        notChecked: ["SAML sign-in"],
        noLongerFinds: ["V-7", "V-8"],
      },
      reply(
        "Sweep S-3 finished: found 1, no longer finds 2, made 1 Fixed.",
        "V-7: Fixed, confirmed by this Sweep",
        "V-8: stays Open; this Sweep ran on the harness and model that made the fix; a Sweep on a different harness or model must confirm"
      )
    );

    expect(line(view)).toBe("Finished sweep 3 checked · 1 not checked");
    expect(view.caption).toBe("found 1 · 1 fixed");

    const well = listWell(view);

    expect(well.heading).toBe("No longer found");
    expect(well.lines.map((l) => [l.id, l.title, l.note[0]?.text])).toEqual([
      ["V-7", "fixed, confirmed by this sweep", undefined],
      [
        "V-8",
        "stays open",
        "this Sweep ran on the harness and model that made the fix; a Sweep on a different harness or model must confirm",
      ],
    ]);
    expect(well.prose.map((row) => [row.label, row.text])).toEqual([
      ["Checked", "a.ts\nb.ts\nc.ts"],
      ["Not checked", "SAML sign-in"],
    ]);
  });

  test("reading the list counts what matched; reading one opens it in full", () => {
    const list = call(
      "vulnerabilities",
      { status: "open" },
      reply(
        "2 open Vulnerabilities, highest severity first:",
        V12,
        V9,
        "Sweeps, newest first (1):",
        "S-3 · claude · claude-opus-5-5 · sign-in · finished, found 1, fixed 1"
      )
    );

    expect(line(list)).toBe("Read vulnerabilities open");
    expect(list.caption).toBe("2 open");
    expect(listWell(list).lines.map((l) => l.id)).toEqual(["V-12", "V-9"]);

    const one = call(
      "vulnerabilities",
      { id: "V-12" },
      reply(
        V12,
        "Where: apps/api/src/resume.ts:41-58",
        "Evidence (Proved):",
        "  $ curl -X POST /resume",
        "200 OK"
      )
    );

    expect(line(one)).toBe("Read V-12 High · Resume skips sign-in · after a revoke");
    expect(listWell(one).prose.at(-1)).toEqual({
      label: "Evidence (Proved)",
      text: "$ curl -X POST /resume\n200 OK",
    });
    expect(listWell(one).rows[0]?.value[0]?.text).toBe("Proved · open");
    expect(one.reply).toBeNull();
    expect(one.vulnerabilities).toEqual({ id: "V-12" });
  });

  test("a Sweep read by id names it", () => {
    const view = call(
      "vulnerabilities",
      { sweep: "S-3" },
      reply(
        "S-3 · claude · claude-opus-5-5 · sign-in · finished, found 1, fixed 1",
        "Not checked: SAML sign-in"
      )
    );

    expect(line(view)).toBe("Read sweep S-3");
    expect(listWell(view).prose).toEqual([{ label: "Not checked", text: "SAML sign-in" }]);
  });
});
