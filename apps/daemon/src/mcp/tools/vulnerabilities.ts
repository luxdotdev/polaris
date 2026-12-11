/**
 * The Vulnerability tools (ADR 0123), on every binding: `sweep_start` (or an import),
 * `vulnerability_record` (or an update), `sweep_finish` and `vulnerabilities`, over the Workspace.
 */
import {
  rankVulnerabilities,
  type CommandId,
  type ConstellationRejected,
  type NotFound,
  recordNumber,
  standingFixes,
  SweepCoverage,
  SweepId,
  type Vulnerability,
  type VulnerabilityDraft,
  VulnerabilityId,
  type VulnerabilityRefused,
  VulnerabilityStatus,
  VulnerabilityToolView,
} from "@polaris/protocol";
import { Effect, Match, Schema } from "effect";
import { textHeld } from "../../constellation/sweeps/index.ts";
import type { ServiceError } from "../../services.ts";
import {
  listed,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { runningSweep } from "../../vulnerabilities/decider.ts";
import { fingerprintsOf, locationKey } from "../../vulnerabilities/fingerprint.ts";
import { inputDecodeOptions } from "../inputIssues.ts";
import type { SessionTools } from "../sessions/index.ts";
import { splitRequestId } from "./idempotency.ts";
import { sessionTool, text } from "./session.ts";
import {
  errorResult,
  flatJsonSchema,
  inputRejection,
  jsonSchema,
  READ_ONLY,
  rejection,
  requestIdRejection,
  withRequestId,
  type BoundTool,
  type McpToolResult,
  type ToolCaller,
} from "./shared.ts";
import {
  detail,
  dismissalLine,
  listing,
  oneLine,
  outcomes,
  runner,
  sweepDetail,
  sweepLine,
} from "./vulnerabilitiesFormat.ts";
import { notYetAvailable } from "../../vulnerabilities/refusals.ts";
import {
  CheckoutInput,
  commitLinks,
  draftOf,
  FinishInput,
  Line,
  provedBy,
  RecordInput,
  UpdateInput,
  updateKind,
} from "./vulnerabilitiesInput.ts";
import {
  detailFields,
  firstEntries,
  outcomeViews,
  refusedView,
  rowView,
  standingOf,
  sweepFields,
  sweepView,
  withView,
} from "./vulnerabilitiesView.ts";

const View = VulnerabilityToolView.cases;

const START =
  'Start a Sweep: your security pass over one part of this workspace. Call it before looking for flaws; scope names the part ("the auth routes", "apps/api"). It answers the Sweep\'s id and the Open Vulnerabilities already recorded here, so you re-check the ones in your scope instead of recording them twice. One Sweep runs per session; end it with sweep_finish. Pass importPath instead of scope to import a scanner\'s report as a finished Sweep: a SARIF 2.1.0 file (Semgrep, CodeQL, any emitter), a Codex Security findings.json, or a Codex Security scan directory (~/.codex/state/plugins/codex-security/scans/<repo>/<scan>), in this workspace, your working directory or the Codex Security scans, relative to your working directory. Results already recorded are credited, not duplicated; importing the same report again changes nothing; suppressions become dismissal proposals for the user; an imported Sweep never makes a Vulnerability Fixed.';

const RECORD =
  "Record a security flaw you found in your running Sweep (sweep_start first). Give a title, severity (critical: anyone, without signing in, takes control; high; medium; low: a hardening gap), locations, a description, the attack scenario (who does what and gets what), and proof when you have it: with proof it is Proved, without it is Reasoned. Polaris matches it against this checkout's records and related paired Sweeps: a flaw already recorded answers its existing id and credits your Sweep, keeping your severity beside the others. Pass known when you know the id. To add to a recorded one, pass its id instead of a new record, with any of proof, suggestedFix, commits, or fix when you fixed it in this session: a fix never makes it Fixed, which takes a later Sweep on a different harness or model that no longer finds it. With id, proposeDismissal asks the user to dismiss it (false-positive, wont-fix, used-in-tests, mitigated) with a note saying why; only the user dismisses. { id, duplicateOf } merges it into the Vulnerability it repeats.";

const FINISH =
  "End your running Sweep. clean lists what you checked and found nothing in, notChecked what in scope you did not get to: both are kept, so the next Sweep knows where to look. noLongerFinds names Vulnerabilities you re-checked and no longer find, including ones already Fixed. An Open Vulnerability becomes Fixed only when a fix was recorded before your Sweep started, on a different harness or model; the answer says which.";

const QUERY =
  "Read this checkout's Vulnerabilities, including earlier rounds of related paired Sweeps. Unchanged code may be labelled pre-existing. Records are ranked by severity, then Proved before Reasoned. status is open (default), fixed, dismissed or all; path keeps those with a location containing it; id opens one in full (description, attack scenario, evidence, fixes, who found it); sweep opens one Sweep's coverage. Read it before fixing a flaw, and before a Sweep to see what is known.";

const DEFAULT_LIMIT = 30;

type Failure = VulnerabilityRefused | NotFound | ServiceError;

const failed = (error: Failure): ConstellationRejected =>
  Match.value(error).pipe(
    Match.tag("VulnerabilityRefused", (e) => rejection(e.code, e.message, e.fix)),
    Match.tag("NotFound", (e) =>
      rejection(
        "E-NOT-FOUND",
        `No ${e.what} "${e.id}" on this Host`,
        "Call vulnerabilities to see what is recorded in this checkout."
      )
    ),
    Match.tag("ServiceError", () =>
      rejection("E-STORE", "The Vulnerabilities couldn't be saved", "Try again shortly.")
    ),
    Match.exhaustive
  );

const notReady = rejection(
  "E-NOT-READY",
  "Vulnerabilities aren't running on this Host",
  "Continue without them, and say what you found in your reply."
);

const access = (sessions: SessionTools) =>
  sessions.vulnerabilities === undefined
    ? Effect.fail(notReady)
    : Effect.succeed(sessions.vulnerabilities);

/**
 * Which of the session's Sweeps a call belongs to, so the same input in a later Sweep is a
 * new call and not a retry: `finished` for starting one, `latest` for work inside one.
 */
type Epoch = "finished" | "latest" | "none";

const epochOf = (sessions: SessionTools, caller: ToolCaller, epoch: Epoch) => {
  if (epoch === "none" || sessions.vulnerabilities === undefined) return Effect.succeed("");

  return sessions.vulnerabilities.book(caller.sessionId).pipe(
    Effect.map(({ book }) => {
      const own = [...book.sweeps.values()].filter((one) => one.sessionId === caller.sessionId);
      const last = epoch === "latest" ? own.at(-1) : own.findLast((one) => one.endedAt !== null);

      return String(last?.id ?? "");
    }),
    // The call itself reports what is wrong with the session.
    Effect.orElseSucceed(() => "")
  );
};

/** A refusal as the agent reads it, with its findings in the view for Clients. */
const refusedWithView = <R>(effect: Effect.Effect<McpToolResult, ConstellationRejected, R>) =>
  effect.pipe(
    Effect.catchTag("ConstellationRejected", (error) =>
      Effect.succeed(withView(errorResult(error), refusedView(error)))
    )
  );

/** A tool that commits: its command id comes from the call, so a retry acts once. */
const committing = <S extends Schema.Decoder<unknown>>(
  tool: {
    readonly name: string;
    readonly description: string;
    readonly schema: S;
    readonly epoch: (input: S["Type"]) => Epoch;
    /** The alternatives of a union input, advertised as one flat object. */
    readonly alternatives?: ReadonlyArray<Schema.Constraint>;
  },
  caller: ToolCaller,
  sessions: SessionTools,
  run: (input: S["Type"], id: CommandId) => Effect.Effect<McpToolResult, ConstellationRejected>
): BoundTool => ({
  name: tool.name,
  description: tool.description,
  inputSchema: withRequestId(
    tool.alternatives === undefined ? jsonSchema(tool.schema) : flatJsonSchema(tool.alternatives)
  ),
  call: (input) =>
    Effect.runPromise(
      splitRequestId(input).pipe(
        Effect.mapError((error) => requestIdRejection(tool.name, error, input)),
        Effect.flatMap(({ requestId, rest }) =>
          Effect.map(
            Schema.decodeUnknownEffect(tool.schema)(rest, inputDecodeOptions).pipe(
              Effect.mapError((error) => inputRejection(tool.name, error, rest))
            ),
            (decoded) => ({ decoded, requestId, rest })
          )
        ),
        Effect.flatMap(({ decoded, requestId, rest }) =>
          Effect.flatMap(epochOf(sessions, caller, tool.epoch(decoded)), (epoch) => {
            // An explicit key stands alone: its id is a pure function of the key and input.
            const keyed = requestId === undefined ? { input: rest, epoch } : rest;
            const call = caller.ids.begin(caller.sessionId, tool.name, requestId, keyed);

            return run(decoded, call.id).pipe(Effect.tapError(() => Effect.sync(call.rejected)));
          })
        ),
        refusedWithView
      )
    ),
});

const ScopeInput = Schema.Struct({
  scope: Line.annotate({ description: 'The part you sweep: "the auth routes", "apps/api".' }),
});

const ImportInput = Schema.Struct({
  importPath: Line.annotate({
    description:
      "Instead of scope: a .sarif or findings.json file, or a Codex Security scan directory, to import as a finished Sweep.",
  }),
});

const SweepStartInput = Schema.Union([ScopeInput, ImportInput]);

const sweepStart = (caller: ToolCaller, sessions: SessionTools) =>
  committing(
    {
      name: "sweep_start",
      description: START,
      schema: SweepStartInput,
      alternatives: [ScopeInput, ImportInput],
      epoch: (input) => ("importPath" in input ? "none" : "finished"),
    },
    caller,
    sessions,
    (input, id) =>
      Effect.gen(function* () {
        if ("importPath" in input) return yield* imported(caller, sessions, input.importPath, id);
        const tools = yield* access(sessions);

        const book = yield* tools
          .run(caller.sessionId, id, VulnerabilityCommand.StartSweep({ scope: input.scope }))
          .pipe(Effect.mapError(failed));

        const sweep = runningSweep(book, caller.sessionId);

        if (sweep === undefined)
          return text(["That Sweep has finished.", "Next: Call sweep_start for a new one."]);
        const open = listed(book).filter((v) => v.status === "open");

        const said = text([
          `Sweep ${sweep.id} started on ${sweep.scope} (${runner(sweep)}).`,
          ...(open.length === 0
            ? ["No Open Vulnerabilities are recorded in this checkout."]
            : [
                `Open Vulnerabilities in this checkout (${open.length}); re-check the ones in your scope:`,
                ...listing(open, DEFAULT_LIMIT),
              ]),
          "Next: Record each flaw with vulnerability_record (known for one listed here), then call sweep_finish with what you checked and which of these you no longer find.",
        ]);

        return withView(
          said,
          View.SweepStarted.make({
            sweep: sweepView(sweep),
            open: firstEntries(rankVulnerabilities(open), DEFAULT_LIMIT).map(rowView),
            openTotal: open.length,
          })
        );
      })
  );

/** What the record's history means for the agent that just found it. */
const standing = (v: Vulnerability): ReadonlyArray<string> => {
  if (v.status === "dismissed")
    return [
      `${dismissalLine(v) ?? "Dismissed by the user"}. It stays Dismissed; your Sweep is credited.`,
    ];

  if (v.status === "fixed")
    return [
      v.fixedBy === null
        ? "It stays Fixed. Your Sweep is credited."
        : `It stays Fixed: Sweep ${v.fixedBy} confirmed its fix after your Sweep started. Your Sweep is credited. If it is still there, finish this Sweep, start a new one and record it again: that reopens it.`,
    ];

  return v.fixes.length > 0 && standingFixes(v).length === 0
    ? [
        "A fix was recorded for it before; finding it again means that fix did not hold. It is Open.",
      ]
    : [];
};

const recorded = (
  book: VulnerabilityBook,
  v: Vulnerability,
  caller: ToolCaller,
  draft: VulnerabilityDraft
) => {
  const sweep = runningSweep(book, caller.sessionId);
  const first = v.credits[0]?.sweepId;
  const isNew = first !== undefined && first === sweep?.id;

  const said = text([
    isNew
      ? `Recorded ${v.id}.`
      : `Already recorded as ${v.id}, first found by Sweep ${first ?? "?"}; your Sweep is credited too.`,
    // Its own words when the stored text is another pair's, held from it (ENG-1102).
    isNew && textHeld(v)
      ? oneLine({
          id: v.id,
          severity: v.severity,
          status: v.status,
          evidence: draft.evidence,
          locations: draft.locations,
          title: draft.title,
        })
      : oneLine(v),
    ...standing(v),
    `Next: Add proof with vulnerability_record { id: "${v.id}", proof } when you have it, and keep sweeping.`,
  ]);

  return withView(
    said,
    View.Recorded.make({
      vulnerability: rowView(v),
      standing: standingOf(v, isNew),
      firstFoundBy: first ?? null,
    })
  );
};

const RecordOrUpdateInput = Schema.Union([RecordInput, UpdateInput]);

const record = (caller: ToolCaller, sessions: SessionTools) =>
  committing(
    {
      name: "vulnerability_record",
      description: RECORD,
      schema: RecordOrUpdateInput,
      alternatives: [RecordInput, UpdateInput],
      epoch: (input) => ("id" in input ? "none" : "latest"),
    },
    caller,
    sessions,
    (input, id) =>
      Effect.gen(function* () {
        if ("id" in input) return yield* updateOne(caller, sessions, input, id);
        const tools = yield* access(sessions);
        const draft = yield* draftOf(caller.sessionId, input);
        const fingerprints = fingerprintsOf(draft, input.code ?? null);
        const known = input.known ?? null;

        const book = yield* tools
          .run(caller.sessionId, id, VulnerabilityCommand.Record({ draft, fingerprints, known }))
          .pipe(Effect.mapError(failed));

        // The same lookup the decider made, on the book that now holds the record.
        const v =
          known === null
            ? listed(book).find((one) => one.fingerprints.some((f) => fingerprints.includes(f)))
            : resolveVulnerability(book, known);

        return v === undefined
          ? yield* rejection("E-STORE", "The record couldn't be read back", "Call vulnerabilities.")
          : recorded(book, v, caller, draft);
      })
  );

const named = (book: VulnerabilityBook, id: VulnerabilityId) => {
  const found = resolveVulnerability(book, id);

  return found === undefined
    ? Effect.fail(
        rejection(
          "E-UNKNOWN",
          `${id} is not a Vulnerability of this checkout`,
          "Call vulnerabilities to list the ones recorded here."
        )
      )
    : Effect.succeed(found);
};

const updateNotes = (v: Vulnerability, input: typeof UpdateInput.Type) => {
  const notes: Array<string> = [];

  if (input.fix !== undefined)
    notes.push(
      v.status === "open"
        ? `Your fix is recorded. ${v.id} stays Open until a later Sweep on a different harness or model no longer finds it.`
        : "Your fix was recorded."
    );

  if (input.proposeDismissal !== undefined)
    notes.push(
      v.status === "open"
        ? "Your proposal to dismiss it is recorded; the user decides. It stays Open until then."
        : "Your proposal to dismiss it was recorded; the user decides."
    );

  return notes;
};

const updated = (v: Vulnerability, input: typeof UpdateInput.Type) =>
  withView(
    text([`Updated ${v.id}.`, oneLine(v), ...updateNotes(v, input), "Next: Continue."]),
    View.Updated.make({ vulnerability: rowView(v) })
  );

/** `vulnerability_record {id, …}`: evidence, commits, a fix, a dismissal proposal or a merge. */
const updateOne = (
  caller: ToolCaller,
  sessions: SessionTools,
  input: typeof UpdateInput.Type,
  id: CommandId
) =>
  Effect.gen(function* () {
    const tools = yield* access(sessions);
    const kind = yield* updateKind(input);

    if (kind.kind === "merge") {
      const book = yield* tools
        .run(caller.sessionId, id, VulnerabilityCommand.Merge({ from: input.id, into: kind.into }))
        .pipe(Effect.mapError(failed));

      const into = yield* named(book, kind.into);

      return withView(
        text([`Merged ${input.id} into ${into.id}.`, oneLine(into), "Next: Continue."]),
        View.Merged.make({ from: input.id, into: rowView(into) })
      );
    }

    const book = yield* tools
      .run(
        caller.sessionId,
        id,
        VulnerabilityCommand.Update({
          vulnerabilityId: input.id,
          evidence: yield* provedBy(caller.sessionId, input.proof),
          suggestedFix: input.suggestedFix ?? null,
          fix:
            input.fix === undefined
              ? null
              : { commit: input.fix.commit ?? null, note: input.fix.note ?? null },
          proposeDismissal: input.proposeDismissal ?? null,
          links: commitLinks(input.commits),
        })
      )
      .pipe(Effect.mapError(failed));

    return updated(yield* named(book, input.id), input);
  });

/** The ids the Sweep left as they were: not Open when it finished. */
const untouched = (
  book: VulnerabilityBook,
  asked: ReadonlyArray<VulnerabilityId>,
  kept: ReadonlyArray<VulnerabilityId>
) =>
  asked.flatMap((id) => {
    const v = resolveVulnerability(book, id);

    return v === undefined || kept.includes(v.id) ? [] : [v.id];
  });

const finish = (caller: ToolCaller, sessions: SessionTools) =>
  committing(
    { name: "sweep_finish", description: FINISH, schema: FinishInput, epoch: () => "latest" },
    caller,
    sessions,
    (input, id) =>
      Effect.gen(function* () {
        const tools = yield* access(sessions);
        const noLongerFinds = input.noLongerFinds ?? [];

        const book = yield* tools
          .run(
            caller.sessionId,
            id,
            VulnerabilityCommand.FinishSweep({
              coverage: new SweepCoverage({ clean: input.clean, notChecked: input.notChecked }),
              noLongerFinds,
            })
          )
          .pipe(Effect.mapError(failed));

        const sweep = [...book.sweeps.values()].findLast(
          (one) => one.sessionId === caller.sessionId && one.endedAt !== null
        );

        if (sweep === undefined)
          return yield* rejection(
            "E-STORE",
            "The Sweep couldn't be read back",
            "Call vulnerabilities."
          );

        const left = untouched(book, noLongerFinds, sweep.noLongerFound);

        return withView(
          text([
            `Sweep ${sweep.id} finished: found ${sweep.found.length}, no longer finds ${sweep.noLongerFound.length}, made ${sweep.fixed.length} Fixed.`,
            ...outcomes(book, sweep),
            ...left.map((id) => `${id}: was not Open when your Sweep finished; nothing changed`),
            "Next: Report what you found; the user decides what to dismiss.",
          ]),
          View.SweepFinished.make({
            sweep: sweepView(sweep),
            ...outcomeViews(book, sweep, left),
          })
        );
      })
  );

/** `sweep_start {importPath}`: a scanner's report as one finished Sweep. */
const imported = (caller: ToolCaller, sessions: SessionTools, path: string, id: CommandId) =>
  Effect.gen(function* () {
    const tools = yield* access(sessions);

    const done = yield* tools
      .importReport(caller.sessionId, id, path)
      .pipe(Effect.mapError(failed));

    const { book } = yield* tools.book(caller.sessionId).pipe(Effect.mapError(failed));
    const sweep = done.sweep;

    if (done.alreadyImported)
      return text([
        `This report was imported before as Sweep ${sweep.id}; nothing changed.`,
        `Next: Read it with vulnerabilities { sweep: "${sweep.id}" }.`,
      ]);

    const proposed = listed(book).filter(
      (v) => sweep.found.includes(v.id) && v.proposedDismissal?.sessionId === caller.sessionId
    );

    return text([
      `Imported as Sweep ${sweep.id} (${runner(sweep)}): ${done.recorded.length} new, ${done.foundAgain.length} found again, ${done.skipped} results skipped (not a failure, or no location), ${sweep.noLongerFound.length} no longer found.`,
      ...listing(
        sweep.found.flatMap((vid) => resolveVulnerability(book, vid) ?? []),
        DEFAULT_LIMIT
      ),
      ...(proposed.length === 0
        ? []
        : [
            `Suppressed in the report, proposed for dismissal: ${proposed.map((v) => v.id).join(", ")}.`,
          ]),
      "Next: Check the new ones in the code; prove or fix them with vulnerability_record { id, … }.",
    ]);
  });

const QueryInput = Schema.Struct({
  status: Schema.optionalKey(Schema.Union([VulnerabilityStatus, Schema.Literal("all")])),
  path: Schema.optionalKey(Line),
  id: Schema.optionalKey(VulnerabilityId),
  sweep: Schema.optionalKey(SweepId),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  checkout: Schema.optionalKey(CheckoutInput),
});

const matching = (book: VulnerabilityBook, input: typeof QueryInput.Type) => {
  const status = input.status ?? "open";

  return listed(book).filter(
    (v) =>
      (status === "all" || v.status === status) &&
      (input.path === undefined ||
        v.locations.some((location) => locationKey(location).includes(input.path ?? "")))
  );
};

const overview = (book: VulnerabilityBook, input: typeof QueryInput.Type) => {
  const found = matching(book, input);
  const status = input.status ?? "open";

  const sweeps = [...book.sweeps.values()]
    .toSorted((a, b) => recordNumber(b.id) - recordNumber(a.id))
    .slice(0, 5);

  const said = text([
    found.length === 0
      ? `No ${status === "all" ? "" : `${status} `}Vulnerabilities match in this checkout.`
      : `${found.length} ${status === "all" ? "" : `${status} `}Vulnerabilities, highest severity first:`,
    ...listing(found, input.limit ?? DEFAULT_LIMIT),
    ...(sweeps.length === 0
      ? ["No Sweep has run in this checkout."]
      : [`Sweeps, newest first (${book.sweeps.size}):`, ...sweeps.map(sweepLine)]),
    'Next: Open one with vulnerabilities { id: "V-1" }, or a Sweep with { sweep: "S-1" }.',
  ]);

  return withView(
    said,
    View.Listed.make({
      status,
      vulnerabilities: firstEntries(rankVulnerabilities(found), input.limit ?? DEFAULT_LIMIT).map(
        rowView
      ),
      total: found.length,
      sweeps: sweeps.map(sweepView),
      sweepsTotal: book.sweeps.size,
    })
  );
};

const query = (caller: ToolCaller, sessions: SessionTools): BoundTool => ({
  ...sessionTool("vulnerabilities", QUERY, QueryInput, (input) =>
    refusedWithView(
      Effect.gen(function* () {
        const tools = yield* access(sessions);

        // ENG-1416 reads `checkout` through `tools.bookIn` and names each record's book.
        if (input.checkout !== undefined)
          return yield* Effect.fail(
            failed(notYetAvailable("Reading another checkout's Vulnerabilities"))
          );

        const { book } = yield* tools.book(caller.sessionId).pipe(Effect.mapError(failed));

        if (input.id !== undefined) {
          const v = yield* named(book, input.id);

          return withView(
            text(detail(v)),
            View.Detail.make({ vulnerability: rowView(v), fields: detailFields(v) })
          );
        }

        if (input.sweep === undefined) return overview(book, input);
        const sweep = book.sweeps.get(input.sweep);

        return sweep === undefined
          ? yield* rejection(
              "E-UNKNOWN",
              `${input.sweep} is not a Sweep of this checkout`,
              "Call vulnerabilities to list the Sweeps that ran here."
            )
          : withView(
              text(sweepDetail(sweep)),
              View.SweepDetail.make({ sweep: sweepView(sweep), fields: sweepFields(sweep) })
            );
      })
    )
  ),
  annotations: READ_ONLY,
});

/** Every binding: any Agent Session may sweep, record, fix and read its Workspace's Vulnerabilities. */
export const vulnerabilityTools = (
  caller: ToolCaller,
  sessions: SessionTools
): ReadonlyArray<BoundTool> => [
  sweepStart(caller, sessions),
  record(caller, sessions),
  finish(caller, sessions),
  query(caller, sessions),
];
