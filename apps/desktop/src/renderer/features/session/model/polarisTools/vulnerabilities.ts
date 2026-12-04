/**
 * The Vulnerability tools as rows (ADR 0123): `sweep_start`, `vulnerability_record`,
 * `vulnerability_update`, `sweep_finish` and `vulnerabilities`, each with its Severity as a
 * badge and a foot link into the Vulnerabilities view.
 */
import { DISMISSAL_REASON_LABELS, DismissalReason, Severity } from "@polaris/protocol";
import { Schema } from "effect";
import type { ToolResult } from "./result.ts";
import type { Built, FieldRow, Head, ProseRow, Segment, Well } from "./types.ts";
import {
  asLine,
  badge,
  labelled,
  outcomeLines,
  recordLine,
  recordLines,
  runnerSegment,
  sweepFinished,
  sweepStarted,
} from "./vulnerabilityReply.ts";
import { clip, count, shortHead } from "./words.ts";

const Str = Schema.String;

const opt = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema);

const Location = Schema.Struct({
  path: opt(Str),
  startLine: opt(Schema.Number),
  endLine: opt(Schema.Number),
  service: opt(Str),
  route: opt(Str),
});

const Proof = Schema.Struct({
  test: opt(Str),
  name: opt(Str),
  command: opt(Str),
  output: opt(Str),
  transcript: opt(Str),
});

export const StartInput = Schema.Struct({ scope: opt(Str) });

export const RecordInput = Schema.Struct({
  title: opt(Str),
  severity: opt(Severity),
  locations: opt(Schema.Array(Location)),
  description: opt(Str),
  attackScenario: opt(Str),
  suggestedFix: opt(Str),
  proof: opt(Schema.Array(Proof)),
  cwe: opt(Str),
  known: opt(Str),
});

export const UpdateInput = Schema.Struct({
  id: opt(Str),
  proof: opt(Schema.Array(Proof)),
  suggestedFix: opt(Str),
  fix: opt(Schema.Struct({ commit: opt(Str), note: opt(Str) })),
  proposeDismissal: opt(Schema.Struct({ reason: opt(DismissalReason), note: opt(Str) })),
  commits: opt(Schema.Array(Str)),
  duplicateOf: opt(Str),
});

export const FinishInput = Schema.Struct({
  clean: opt(Schema.Array(Str)),
  notChecked: opt(Schema.Array(Str)),
  noLongerFinds: opt(Schema.Array(Str)),
});

export const QueryInput = Schema.Struct({
  status: opt(Str),
  path: opt(Str),
  id: opt(Str),
  sweep: opt(Str),
});

const mono = (text: string): Segment => ({ text, mono: true });

const where = (location: typeof Location.Type) => {
  if (location.service !== undefined)
    return [location.service, location.route].filter((part) => part !== undefined).join(" ");
  const { path = "", startLine, endLine } = location;

  if (startLine === undefined) return path;

  return endLine === undefined || endLine === startLine
    ? `${path}:${startLine}`
    : `${path}:${startLine}-${endLine}`;
};

const proofText = (proof: typeof Proof.Type) => {
  if (proof.test !== undefined)
    return proof.name === undefined ? proof.test : `${proof.test} (${proof.name})`;

  if (proof.command !== undefined)
    return proof.output === undefined
      ? `$ ${proof.command}`
      : `$ ${proof.command}\n${proof.output}`;

  return proof.transcript ?? "";
};

const prose = (label: string, text: string | undefined, isMono = false): Array<ProseRow> =>
  text === undefined || text.trim() === "" ? [] : [{ label, text, mono: isMono }];

const proofRows = (proof: ReadonlyArray<typeof Proof.Type> | undefined) =>
  (proof ?? []).flatMap((one, i) => prose(i === 0 ? "Proof" : "", proofText(one), true));

const well = (parts: Partial<Extract<Well, { kind: "vulnerabilities" }>>): Well => ({
  kind: "vulnerabilities",
  rows: [],
  prose: [],
  heading: null,
  lines: [],
  more: null,
  ...parts,
});

const fact = (label: string, value: ReadonlyArray<Segment>): Array<FieldRow> =>
  value.length === 0 ? [] : [{ label, value }];

const head = (
  verbs: Head["verbs"],
  subject: Segment | null,
  detail: ReadonlyArray<Segment>,
  caption: string | null = null
): Head => ({ verbs, subject, detail, caption });

const sweepWell = (
  id: string | null,
  runner: string | null,
  rest: Partial<Parameters<typeof well>[0]>
) =>
  well({
    rows: [
      ...fact("Sweep", id === null ? [] : [mono(id)]),
      ...fact("Runs on", runner === null ? [] : [runnerSegment(runner)]),
    ],
    ...rest,
  });

/** "Started sweep · sign-in and sessions", opening to the Open records it should re-check. */
export const sweepStart = ({ scope }: typeof StartInput.Type, result: ToolResult | null): Built => {
  const started = sweepStarted(result?.summary ?? "");
  const { lines, more } = recordLines(result?.body ?? []);

  return {
    head: head(
      ["Starting sweep", "Started sweep", "start a sweep"],
      scope === undefined ? null : { text: clip(scope) },
      [],
      lines.length === 0
        ? null
        : `${count(lines.length, "open vulnerability", "open vulnerabilities")} to re-check`
    ),
    well:
      result === null
        ? null
        : sweepWell(started?.id ?? null, started?.runner ?? null, {
            heading: lines.length === 0 ? null : "Open in this workspace",
            lines,
            more,
          }),
    links: [],
    vulnerabilities: { id: null },
  };
};

/** The reply's standing for a record found again: the one thing worth reading folded. */
const standing = (result: ToolResult | null) => {
  const said = [result?.summary ?? "", ...(result?.body ?? [])].join("\n");

  if (said.includes("It stays Dismissed")) return "stays dismissed";

  if (said.includes("It stays Fixed")) return "stays fixed";

  if (said.includes("that fix did not hold")) return "fix didn't hold";

  return said.startsWith("Already recorded as") ? "already recorded" : null;
};

/** "Recorded V-12 · High · Proved · SQL injection in search". */
export const record = (input: typeof RecordInput.Type, result: ToolResult | null): Built => {
  const line = recordLine(result?.body[0]);
  const id = line?.id ?? input.known ?? null;
  const severity = line?.severity ?? input.severity;
  const proved = (input.proof?.length ?? 0) > 0;
  const evidence = line?.evidence ?? (proved ? "Proved" : "Reasoned");
  const title = line?.title ?? input.title;

  return {
    head: head(
      ["Recording", "Recorded", "record"],
      id === null ? null : mono(id),
      [
        ...(severity === undefined ? [] : [badge(severity)]),
        { text: title === undefined ? `· ${evidence}` : `· ${evidence} · ${clip(title)}` },
      ],
      standing(result)
    ),
    well: well({
      rows: [
        ...fact(
          "Where",
          (input.locations ?? []).map((location) => mono(where(location)))
        ),
        ...fact("Weakness", input.cwe === undefined ? [] : [mono(input.cwe)]),
      ],
      prose: [
        ...prose("Title", input.title),
        ...prose("Description", input.description),
        ...prose("Attack", input.attackScenario),
        ...prose("Suggested fix", input.suggestedFix),
        ...proofRows(input.proof),
      ],
    }),
    links: [],
    vulnerabilities: { id },
  };
};

const updateHead = (input: typeof UpdateInput.Type, marks: ReadonlyArray<Segment>): Head => {
  const subject = input.id === undefined ? null : mono(input.id);
  const dismissal = input.proposeDismissal;

  if (input.duplicateOf !== undefined)
    return head(["Merging", "Merged", "merge"], subject, [
      { text: "into" },
      mono(input.duplicateOf),
      ...marks,
    ]);

  if (dismissal !== undefined) {
    const reason =
      dismissal.reason === undefined
        ? []
        : [{ text: `· ${DISMISSAL_REASON_LABELS[dismissal.reason]}` }];

    return head(
      ["Proposing dismissing", "Proposed dismissing", "propose dismissing"],
      subject,
      [...marks, ...reason],
      "you decide"
    );
  }

  if (input.fix !== undefined) {
    const commit =
      input.fix.commit === undefined ? [] : [{ text: "·" }, mono(shortHead(input.fix.commit))];

    return head(
      ["Recording a fix for", "Recorded a fix for", "record a fix for"],
      subject,
      [...marks, ...commit],
      "open until confirmed"
    );
  }

  const added = [
    ...(input.proof === undefined ? [] : ["proof"]),
    ...(input.suggestedFix === undefined ? [] : ["a suggested fix"]),
    ...(input.commits === undefined ? [] : [count(input.commits.length, "commit")]),
  ];

  return head(["Updating", "Updated", "update"], subject, [
    ...marks,
    ...(added.length === 0 ? [] : [{ text: `· added ${added.join(", ")}` }]),
  ]);
};

/** "Proposed dismissing V-9 · False positive", "Recorded a fix for V-9", "Merged V-9 into V-4". */
export const update = (input: typeof UpdateInput.Type, result: ToolResult | null): Built => {
  const line = recordLine(result?.body[0]);
  const fix = input.fix;
  const dismissal = input.proposeDismissal;

  return {
    head: updateHead(input, line === null ? [] : [badge(line.severity)]),
    well: well({
      rows: fact(
        "Commits",
        (input.commits ?? []).map((sha) => mono(shortHead(sha)))
      ),
      prose: [
        ...prose(
          "Dismiss as",
          dismissal === undefined
            ? undefined
            : [
                dismissal.reason === undefined ? null : DISMISSAL_REASON_LABELS[dismissal.reason],
                dismissal.note,
              ]
                .filter((part) => part != null)
                .join(": ")
        ),
        ...prose(
          "Fix",
          fix === undefined
            ? undefined
            : [fix.commit, fix.note].filter((part) => part !== undefined).join(" · ")
        ),
        ...prose("Suggested fix", input.suggestedFix),
        ...proofRows(input.proof),
      ],
      lines: line === null ? [] : [asLine(line)],
    }),
    links: [],
    vulnerabilities: { id: line?.id ?? input.duplicateOf ?? input.id ?? null },
  };
};

const listed = (items: ReadonlyArray<string> | undefined) =>
  items === undefined || items.length === 0 ? undefined : items.join("\n");

/** "Finished sweep · 14 checked · 2 not checked", opening to what came of each record. */
export const sweepFinish = (input: typeof FinishInput.Type, result: ToolResult | null): Built => {
  const finished = sweepFinished(result?.summary ?? "");
  const clean = input.clean?.length ?? 0;
  const notChecked = input.notChecked?.length ?? 0;

  const caption =
    finished === null
      ? null
      : [
          `found ${finished.found}`,
          ...(finished.fixed > 0 ? [`${finished.fixed} fixed`] : []),
        ].join(" · ");

  return {
    head: head(
      ["Finishing sweep", "Finished sweep", "finish the sweep"],
      null,
      [
        {
          text: [`${clean} checked`, ...(notChecked > 0 ? [`${notChecked} not checked`] : [])].join(
            " · "
          ),
        },
      ],
      caption
    ),
    well: sweepWell(finished?.id ?? null, null, {
      prose: [
        ...prose("Checked", listed(input.clean)),
        ...prose("Not checked", listed(input.notChecked)),
      ],
      heading: finished === null || finished.noLongerFinds === 0 ? null : "No longer found",
      lines: outcomeLines(result?.body ?? []),
    }),
    links: [],
    vulnerabilities: { id: null },
  };
};

/** One record read in full: its line, then each labelled part of the reply. */
const readOne = (id: string, result: ToolResult | null): Built => {
  const line = recordLine(result?.summary);
  const parts = labelled(result?.body ?? []);

  return {
    head: head(
      ["Reading", "Read", "read"],
      mono(id),
      line === null ? [] : [badge(line.severity), { text: `· ${clip(line.title)}` }]
    ),
    well:
      result === null
        ? null
        : well({
            rows: fact(
              "Status",
              line === null ? [] : [{ text: `${line.evidence} · ${line.status}` }]
            ),
            prose: parts.map((part) => ({ label: part.label, text: part.text })),
          }),
    links: [],
    // Its reply's first line is the record, which the row already reads as.
    reply: null,
    vulnerabilities: { id: line?.id ?? id },
  };
};

const readSweep = (id: string, result: ToolResult | null): Built => ({
  head: head(["Reading sweep", "Read sweep", "read sweep"], mono(id), []),
  well:
    result === null
      ? null
      : sweepWell(id, null, {
          prose: labelled(result.body).map((part) => ({ label: part.label, text: part.text })),
        }),
  links: [],
  vulnerabilities: { id: null },
});

const SWEEP_LINE = /^S-\d+ · /;

const MATCHED = /^(\d+) (?:(\w+) )?Vulnerabilities/;

/** "4 open" or "none" from "4 open Vulnerabilities, highest severity first:". */
const matched = (summary: string) => {
  if (summary.startsWith("No ")) return "none match";
  const match = MATCHED.exec(summary);

  return match === null
    ? null
    : [match[1], match[2]].filter((part) => part !== undefined).join(" ");
};

/** "Read vulnerabilities · open", opening to the ranked list and the latest Sweeps. */
export const query = (input: typeof QueryInput.Type, result: ToolResult | null): Built => {
  if (input.id !== undefined) return readOne(input.id, result);

  if (input.sweep !== undefined) return readSweep(input.sweep, result);
  const { lines, more } = recordLines(result?.body ?? []);
  const sweeps = (result?.body ?? []).filter((line) => SWEEP_LINE.test(line));
  const filter = [input.status ?? "open", ...(input.path === undefined ? [] : [input.path])];

  return {
    head: head(
      ["Reading vulnerabilities", "Read vulnerabilities", "read vulnerabilities"],
      null,
      [{ text: filter.join(" · ") }],
      result === null ? null : matched(result.summary)
    ),
    well:
      result === null
        ? null
        : well({
            lines,
            more,
            prose: prose("Sweeps", listed(sweeps), true),
          }),
    links: [],
    vulnerabilities: { id: null },
  };
};
