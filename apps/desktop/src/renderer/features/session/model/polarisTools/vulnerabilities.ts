/**
 * The Vulnerability tools as rows (ADR 0123): `sweep_start`, `vulnerability_record`,
 * `vulnerability_update`, `vulnerability_dismiss`, `sweep_finish` and `vulnerabilities`. Each reads its input and the
 * view Polaris put in `_meta`; without a view the row says what was asked, and Show raw the rest.
 */
import {
  DISMISSAL_REASON_LABELS,
  DismissalReason,
  Severity,
  type SweepRowView,
  VulnerabilityToolView,
} from "@polaris/protocol";
import { Match, Schema } from "effect";
import type { Built, FieldRow, Head, ProseRow, Segment, ToolCallItem, Well } from "./types.ts";
import { decodeInput } from "./inputs.ts";
import {
  badge,
  capped,
  cappedProse,
  EVIDENCE_LABEL,
  oneLine,
  preExistingLabel,
  rowLine,
  runnerSegment,
  viewOf,
} from "./vulnerabilityView.ts";
import { count, shortHead } from "./words.ts";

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

const StartInput = Schema.Struct({ scope: opt(Str) });

const RecordInput = Schema.Struct({
  title: opt(Str),
  severity: opt(Severity),
  locations: opt(Schema.Array(Location)),
  description: opt(Str),
  attackScenario: opt(Str),
  suggestedFix: opt(Str),
  proof: opt(Schema.Array(Proof)),
  cwe: opt(Str),
});

const UpdateInput = Schema.Struct({
  id: opt(Str),
  proof: opt(Schema.Array(Proof)),
  suggestedFix: opt(Str),
  fix: opt(Schema.Struct({ commit: opt(Str), note: opt(Str) })),
  proposeDismissal: opt(Schema.Struct({ reason: opt(DismissalReason), note: opt(Str) })),
  commits: opt(Schema.Array(Str)),
  duplicateOf: opt(Str),
});

const DismissInput = Schema.Struct({
  id: opt(Str),
  reason: opt(DismissalReason),
  agreePreExisting: opt(Schema.Boolean),
  note: opt(Str),
});

const FinishInput = Schema.Struct({
  clean: opt(Schema.Array(Str)),
  notChecked: opt(Schema.Array(Str)),
});

const QueryInput = Schema.Struct({
  status: opt(Str),
  path: opt(Str),
  id: opt(Str),
  sweep: opt(Str),
});

/** The view when it is the one this tool gives; anything else reads as no view. */
const tagged = <const T extends VulnerabilityToolView["_tag"]>(item: ToolCallItem, tag: T) => {
  const view = viewOf(item);

  return view !== null && VulnerabilityToolView.isAnyOf([tag])(view) ? view : null;
};

const mono = (text: string): Segment => ({ text: oneLine(text, 80), mono: true });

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

const well = (parts: Partial<Extract<Well, { kind: "vulnerabilities" }>>): Well => {
  const lines = capped(parts.lines ?? []);

  return {
    kind: "vulnerabilities",
    heading: null,
    ...parts,
    rows: (parts.rows ?? []).slice(0, 10),
    prose: cappedProse(parts.prose ?? []),
    lines: lines.shown,
    more: parts.more ?? lines.more,
  };
};

const fact = (label: string, value: ReadonlyArray<Segment>): Array<FieldRow> =>
  value.length === 0 ? [] : [{ label, value: value.slice(0, 10) }];

const head = (
  verbs: Head["verbs"],
  subject: Segment | null,
  detail: ReadonlyArray<Segment>,
  caption: string | null = null
): Head => ({ verbs, subject, detail, caption });

const sweepRows = (sweep: SweepRowView) => {
  const runner = runnerSegment(sweep);

  return [...fact("Sweep", [mono(sweep.id)]), ...fact("Runs on", runner === null ? [] : [runner])];
};

const listed = (items: ReadonlyArray<string> | undefined) =>
  items === undefined || items.length === 0 ? undefined : items.join("\n");

/** "Started sweep · sign-in and sessions", opening to the Open records it should re-check. */
export const sweepStart = (item: ToolCallItem): Built => {
  const { scope } = decodeInput(StartInput, item);
  const view = tagged(item, "SweepStarted");
  const open = view === null ? null : capped(view.open, view.openTotal);

  return {
    head: head(
      ["Starting sweep", "Started sweep", "start a sweep"],
      scope === undefined ? null : { text: oneLine(scope, 120) },
      [],
      view === null || view.openTotal === 0
        ? null
        : `${count(view.openTotal, "open vulnerability", "open vulnerabilities")} to re-check`
    ),
    well:
      view === null
        ? null
        : well({
            rows: sweepRows(view.sweep),
            heading: view.openTotal === 0 ? null : "Open in this workspace",
            lines: (open?.shown ?? []).map(rowLine),
            more: open?.more ?? null,
          }),
    links: [],
    vulnerabilities: { id: null },
  };
};

const STANDING = {
  new: null,
  "found-again": "already recorded",
  "fix-did-not-hold": "fix didn't hold",
  "stays-fixed": "stays fixed",
  "stays-dismissed": "stays dismissed",
} as const;

/** "Recorded V-12 · High · Proved · SQL injection in search". */
export const record = (item: ToolCallItem): Built => {
  const input = decodeInput(RecordInput, item);
  const view = tagged(item, "Recorded");
  const v = view?.vulnerability;
  const severity = v?.severity ?? input.severity;
  const title = v?.title ?? input.title;
  const proved = (input.proof?.length ?? 0) > 0;
  const evidence = v === undefined ? (proved ? "Proved" : "Reasoned") : EVIDENCE_LABEL[v.evidence];

  return {
    head: head(
      ["Recording", "Recorded", "record"],
      v === undefined ? null : mono(v.id),
      [
        ...(severity === undefined ? [] : [badge(severity)]),
        ...(v === undefined ? [] : preExistingLabel(v)),
        { text: title === undefined ? `· ${evidence}` : `· ${evidence} · ${oneLine(title)}` },
      ],
      view === null ? null : STANDING[view.standing]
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
    vulnerabilities: { id: v?.id ?? null },
  };
};

const dismissalHead = (
  input: typeof UpdateInput.Type,
  subject: Segment | null,
  marks: ReadonlyArray<Segment>
) => {
  const reason = input.proposeDismissal?.reason;

  return head(
    ["Proposing dismissing", "Proposed dismissing", "propose dismissing"],
    subject,
    [...marks, ...(reason === undefined ? [] : [{ text: `· ${DISMISSAL_REASON_LABELS[reason]}` }])],
    "you or the lead decides"
  );
};

const updateHead = (input: typeof UpdateInput.Type, marks: ReadonlyArray<Segment>): Head => {
  const subject = input.id === undefined ? null : mono(input.id);

  if (input.duplicateOf !== undefined)
    return head(["Merging", "Merged", "merge"], subject, [
      { text: "into" },
      mono(input.duplicateOf),
      ...marks,
    ]);

  if (input.proposeDismissal !== undefined) return dismissalHead(input, subject, marks);

  if (input.fix !== undefined) {
    const sha = input.fix.commit;
    const commit = sha === undefined ? [] : [{ text: "·" }, mono(shortHead(sha))];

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

/** What the update was about, as Polaris answered: the merged record, or the one updated. */
const updatedRecord = (item: ToolCallItem) =>
  tagged(item, "Merged")?.into ?? tagged(item, "Updated")?.vulnerability ?? null;

/** "Proposed dismissing V-9 · False positive", "Recorded a fix for V-9", "Merged V-9 into V-4". */
export const update = (item: ToolCallItem): Built => {
  const input = decodeInput(UpdateInput, item);
  const v = updatedRecord(item);
  const { fix, proposeDismissal: dismissal } = input;
  const reason = dismissal?.reason;

  return {
    head: updateHead(input, v === null ? [] : [badge(v.severity), ...preExistingLabel(v)]),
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
            : [reason === undefined ? undefined : DISMISSAL_REASON_LABELS[reason], dismissal.note]
                .filter((part) => part !== undefined)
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
      lines: v === null ? [] : [rowLine(v)],
    }),
    links: [],
    vulnerabilities: { id: v?.id ?? null },
  };
};

/** "Agreed on V-9 · pre-existing": the Lead's agreement with the label (ADR 0129); it stays Open. */
const agree = (item: ToolCallItem, input: typeof DismissInput.Type): Built => {
  const v = tagged(item, "Updated")?.vulnerability;
  const id = v?.id ?? input.id;

  return {
    head: head(
      ["Agreeing on", "Agreed on", "agree on"],
      id === undefined ? null : mono(id),
      v === undefined ? [{ text: "· pre-existing" }] : [badge(v.severity), ...preExistingLabel(v)],
      v === undefined ? null : "stays open; loops leave it out"
    ),
    well: well({
      prose: prose("Note", input.note),
      lines: v === undefined ? [] : [rowLine(v)],
    }),
    links: [],
    vulnerabilities: { id: v?.id ?? null },
  };
};

/** "Dismissed V-9 · False positive": the Lead's own dismissal, opening to its note (ADR 0146). */
export const dismiss = (item: ToolCallItem): Built => {
  const input = decodeInput(DismissInput, item);

  if (input.agreePreExisting === true) return agree(item, input);
  const view = tagged(item, "LeadDismissed");
  const v = view?.vulnerability;
  const id = v?.id ?? input.id;

  const reason =
    view?.reason ?? (input.reason === undefined ? "" : DISMISSAL_REASON_LABELS[input.reason]);

  return {
    head: head(
      ["Dismissing", "Dismissed", "dismiss"],
      id === undefined ? null : mono(id),
      [
        ...(v === undefined ? [] : [badge(v.severity), ...preExistingLabel(v)]),
        ...(reason === "" ? [] : [{ text: `· ${reason}` }]),
      ],
      // A retried call answers with the record as it is now.
      v?.status === "open" ? "reopened by you since" : null
    ),
    well: well({
      prose: prose("Note", view?.note ?? input.note),
      lines: v === undefined ? [] : [rowLine(v)],
    }),
    links: [],
    vulnerabilities: { id: v?.id ?? null },
  };
};

const OUTCOME = {
  fixed: "fixed, confirmed by this sweep",
  "stays-open": "stays open",
  "not-open": "wasn't open; nothing changed",
} as const;

/** "Finished sweep · 14 checked · 2 not checked", opening to what came of each record. */
export const sweepFinish = (item: ToolCallItem): Built => {
  const input = decodeInput(FinishInput, item);
  const view = tagged(item, "SweepFinished");
  const clean = input.clean?.length ?? 0;
  const notChecked = input.notChecked?.length ?? 0;
  const sweep = view?.sweep;
  const outcomes = capped(view?.outcomes ?? [], view?.outcomesTotal);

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
      sweep === undefined
        ? null
        : [`found ${sweep.found}`, ...(sweep.fixed > 0 ? [`${sweep.fixed} fixed`] : [])].join(" · ")
    ),
    well: well({
      rows: sweep === undefined ? [] : sweepRows(sweep),
      prose: [
        ...prose("Checked", listed(input.clean)),
        ...prose("Not checked", listed(input.notChecked)),
      ],
      heading: outcomes.shown.length === 0 ? null : "No longer found",
      more: outcomes.more,
      lines: outcomes.shown.map((outcome) => ({
        id: outcome.id,
        severity: null,
        preExisting: false,
        title: OUTCOME[outcome.outcome],
        note:
          outcome.reason === null
            ? []
            : [{ text: oneLine(outcome.reason, 400), tone: "faint" as const }],
      })),
    }),
    links: [],
    vulnerabilities: { id: null },
  };
};

/** Parts that are code or ids read in mono: a location, a proof, a Sweep's files and records. */
const MONO_FIELDS = new Set([
  "Weakness",
  "Where",
  "Proof",
  "Merged here",
  "Found",
  "No longer found",
  "Made fixed",
  "Checked",
  "Not checked",
]);

const fieldsProse = (fields: ReadonlyArray<{ readonly label: string; readonly text: string }>) =>
  fields.map((part) => ({ label: part.label, text: part.text, mono: MONO_FIELDS.has(part.label) }));

/** One record read in full: its parts, as Polaris listed them. */
const readOne = (id: string, item: ToolCallItem): Built => {
  const view = tagged(item, "Detail");
  const v = view?.vulnerability;

  return {
    head: head(
      ["Reading", "Read", "read"],
      mono(v?.id ?? id),
      v === undefined
        ? []
        : [badge(v.severity), ...preExistingLabel(v), { text: `· ${oneLine(v.title)}` }]
    ),
    well:
      view === null || v === undefined
        ? null
        : well({
            rows: fact("Status", [{ text: `${EVIDENCE_LABEL[v.evidence]} · ${v.status}` }]),
            prose: fieldsProse(view.fields),
          }),
    links: [],
    // Its reply's first line is the record, which the row already reads as.
    reply: null,
    vulnerabilities: { id: v?.id ?? null },
  };
};

const readSweep = (id: string, item: ToolCallItem): Built => {
  const view = tagged(item, "SweepDetail");

  return {
    head: head(["Reading sweep", "Read sweep", "read sweep"], mono(view?.sweep.id ?? id), []),
    well:
      view === null ? null : well({ rows: sweepRows(view.sweep), prose: fieldsProse(view.fields) }),
    links: [],
    vulnerabilities: { id: null },
  };
};

/** "Read vulnerabilities · open", opening to the ranked list and the latest Sweeps. */
export const query = (item: ToolCallItem): Built => {
  const input = decodeInput(QueryInput, item);

  if (input.id !== undefined) return readOne(input.id, item);

  if (input.sweep !== undefined) return readSweep(input.sweep, item);
  const view = tagged(item, "Listed");
  const filter = [input.status ?? "open", ...(input.path === undefined ? [] : [input.path])];
  const list = view === null ? null : capped(view.vulnerabilities, view.total);

  return {
    head: head(
      ["Reading vulnerabilities", "Read vulnerabilities", "read vulnerabilities"],
      null,
      [{ text: oneLine(filter.join(" · "), 120) }],
      view === null
        ? null
        : Match.value(view.total).pipe(
            Match.when(0, () => "none match"),
            Match.orElse((total) =>
              view.status === "all" ? `${total}` : `${total} ${view.status}`
            )
          )
    ),
    well:
      view === null
        ? null
        : well({
            lines: (list?.shown ?? []).map(rowLine),
            more: list?.more ?? null,
            prose: prose(
              "Sweeps",
              listed(
                view.sweeps.map(
                  (s) => `${s.id} · ${oneLine(s.scope, 80)} · found ${s.found}, fixed ${s.fixed}`
                )
              ),
              true
            ),
          }),
    links: [],
    vulnerabilities: { id: null },
  };
};

type ViewTag = VulnerabilityToolView["_tag"];

const ANSWER = new Map<string, ViewTag>([
  ["sweep_start", "SweepStarted"],
  ["vulnerability_record", "Recorded"],
  ["sweep_finish", "SweepFinished"],
]);

/** The view each tool answers with, for this call's input. */
const answers = (name: string, item: ToolCallItem): ReadonlyArray<ViewTag> => {
  if (name === "vulnerability_update")
    return decodeInput(UpdateInput, item).duplicateOf === undefined ? ["Updated"] : ["Merged"];

  if (name === "vulnerability_dismiss")
    return decodeInput(DismissInput, item).agreePreExisting === true
      ? ["Updated"]
      : ["LeadDismissed"];

  if (name !== "vulnerabilities") return [ANSWER.get(name) ?? "Refused"];
  const input = decodeInput(QueryInput, item);

  if (input.id !== undefined) return ["Detail"];

  return input.sweep === undefined ? ["Listed"] : ["SweepDetail"];
};

/** A finished call without the view it answers with: its name and state, the rest in Show raw. */
const plain = (name: string): Built => {
  const words = name.replaceAll("_", " ");

  return {
    head: head([`Running ${words}`, `Ran ${words}`, `run ${words}`], null, []),
    well: null,
    links: [],
    reply: null,
  };
};

/**
 * A row from the input while the call runs or when it was refused, from Polaris's view once it
 * answered; never from the reply's text.
 */
export const viewed =
  (name: string, build: (item: ToolCallItem) => Built) =>
  (item: ToolCallItem): Built => {
    const view = viewOf(item);

    const refused =
      item.status === "failed" ||
      item.status === "declined" ||
      (view !== null && VulnerabilityToolView.guards.Refused(view));

    if (item.status === "running" || refused) return build(item);

    return view !== null && VulnerabilityToolView.isAnyOf(answers(name, item))(view)
      ? build(item)
      : plain(name);
  };
