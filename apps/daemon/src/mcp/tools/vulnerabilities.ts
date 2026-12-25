/**
 * The Vulnerability tools (ADR 0123), on every binding: `sweep_start` (or an import),
 * `vulnerability_record` (or an update), `sweep_finish` and `vulnerabilities`, over the Workspace.
 */
import {
  bookLabel,
  rankVulnerabilities,
  type CommandId,
  type ConstellationRejected,
  standingFixes,
  SweepCoverage,
  SweepId,
  type Vulnerability,
  type VulnerabilityBookSummary,
  type VulnerabilityDraft,
  VulnerabilityId,
  VulnerabilityStatus,
  VulnerabilityToolView,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { textHeld } from "../../constellation/sweeps/index.ts";
import {
  listed,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../../store/vulnerabilities.ts";
import { VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { runningSweep } from "../../vulnerabilities/decider.ts";
import { fingerprintsOf } from "../../vulnerabilities/fingerprint.ts";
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
  dismissalLine,
  earlierLines,
  listing,
  oneLine,
  outcomes,
  runner,
} from "./vulnerabilitiesFormat.ts";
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
  crossBookUpdate,
  DEFAULT_LIMIT,
  elsewhere,
  failed,
  finishedElsewhere,
  knownElsewhere,
  overview,
  readChecked,
  readRecord,
  readSweep,
} from "./vulnerabilitiesAcross.ts";
import { otherCheckout } from "./vulnerabilitiesBooks.ts";
import {
  firstEntries,
  outcomeViews,
  refusedView,
  rowView,
  standingOf,
  sweepView,
  withView,
} from "./vulnerabilitiesView.ts";

const View = VulnerabilityToolView.cases;

const START =
  'Start a Sweep: your security pass over one part of this workspace. Call it before looking for flaws; scope names the part ("the auth routes", "apps/api"). It answers the Sweep\'s id and the Open Vulnerabilities already recorded here, so you re-check the ones in your scope instead of recording them twice. One Sweep runs per session; end it with sweep_finish. Pass importPath instead of scope to import a scanner\'s report as a finished Sweep: a SARIF 2.1.0 file (Semgrep, CodeQL, any emitter), a Codex Security findings.json, or a Codex Security scan directory (~/.codex/state/plugins/codex-security/scans/<repo>/<scan>), in this workspace, your working directory or the Codex Security scans, relative to your working directory. Results already recorded are credited, not duplicated; importing the same report again changes nothing; suppressions become dismissal proposals; an imported Sweep never makes a Vulnerability Fixed.';

const RECORD =
  "Record a security flaw you found in your running Sweep (sweep_start first). Give a title, severity (critical: anyone, without signing in, takes control; high; medium; low: a hardening gap), locations, a description, the attack scenario (who does what and gets what), and proof when you have it: with proof it is Proved, without it is Reasoned. Polaris matches it against this checkout's records and related paired Sweeps: a flaw already recorded answers its existing id and credits your Sweep, keeping your severity beside the others. Pass known when you know the id. To add to a recorded one, pass its id instead of a new record, with any of proof, suggestedFix, commits, or fix when you fixed it in this session: a fix never makes it Fixed, which takes a later Sweep on a different harness or model that no longer finds it. With id, proposeDismissal asks for it to be dismissed (false-positive, wont-fix, used-in-tests, mitigated) with a note saying why; you can't dismiss it yourself. { id, duplicateOf } merges it into the Vulnerability it repeats; while your paired Sweep's review runs it is refused, so keep both and say in your Claim which repeats which. A record of another checkout (vulnerabilities names it) takes only fix or proposeDismissal from you; new records, proof, merges and known stay in your own checkout.";

const FINISH =
  "End your running Sweep. clean lists what you checked and found nothing in, notChecked what in scope you did not get to (up to 200 entries and 8,000 characters each): both are kept, so the next Sweep knows where to look. noLongerFinds names Vulnerabilities you re-checked and no longer find, including ones already Fixed. An Open Vulnerability becomes Fixed only when a fix was recorded before your Sweep started, on a different harness or model, by a session that neither started yours nor was started by it; the answer says which. Passing empty clean and notChecked with no noLongerFinds always closes a running Sweep, even in a full book.";

const QUERY =
  'Read this workspace\'s Vulnerabilities: your own checkout\'s by default, including earlier rounds of related paired Sweeps. checkout reads another: "all" for every checkout, with the checkouts that hold records and their handles; "workspace" for the workspace directory; or a handle such as "S-12" for the checkout that Sweep ran in, removed Worktrees included. id opens one record in full (description, attack scenario, evidence, fixes, who found it) and sweep one Sweep\'s coverage, from any checkout, saying which. Records are ranked by severity, then Proved before Reasoned; unchanged code may be labelled pre-existing. status is open (default), fixed, dismissed or all; path keeps those with a location containing it. Read it before fixing a flaw, and before a Sweep to see what is known. A paired-Sweep worker reads only its own checkout until its review settles.';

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
        const earlier = yield* tools.earlierHere(caller.sessionId).pipe(Effect.mapError(failed));

        const said = text([
          `Sweep ${sweep.id} started on ${sweep.scope} (${runner(sweep)}).`,
          ...(open.length === 0
            ? ["No Open Vulnerabilities are recorded in this checkout."]
            : [
                `Open Vulnerabilities in this checkout (${open.length}); re-check the ones in your scope:`,
                ...listing(open, DEFAULT_LIMIT),
              ]),
          ...earlierLines(earlier),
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

        if (known !== null) yield* knownElsewhere(tools, caller.sessionId, known);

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
        ? "Your proposal to dismiss it is recorded; the user, or the Lead of the Constellation whose Sweep found it, decides. It stays Open until then."
        : "Your proposal to dismiss it was recorded; the user, or the Lead of the Constellation whose Sweep found it, decides."
    );

  return notes;
};

const updated = (
  v: Vulnerability,
  input: typeof UpdateInput.Type,
  holder?: VulnerabilityBookSummary
) =>
  withView(
    text([
      holder === undefined ? `Updated ${v.id}.` : `Updated ${v.id} in ${bookLabel(holder)}.`,
      oneLine(v),
      ...updateNotes(v, input),
      "Next: Continue.",
    ]),
    View.Updated.make({
      vulnerability: holder === undefined ? rowView(v) : { ...rowView(v), book: holder.handle },
    })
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

    const away = yield* elsewhere(
      tools,
      caller.sessionId,
      kind.kind === "merge" ? [input.id, kind.into] : [input.id]
    );

    if (away !== null && kind.kind === "merge") return yield* otherCheckout(away.id, away.holder);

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

    const command = VulnerabilityCommand.Update({
      vulnerabilityId: input.id,
      evidence: yield* provedBy(caller.sessionId, input.proof),
      suggestedFix: input.suggestedFix ?? null,
      fix:
        input.fix === undefined
          ? null
          : { commit: input.fix.commit ?? null, note: input.fix.note ?? null },
      proposeDismissal: input.proposeDismissal ?? null,
      links: commitLinks(input.commits),
    });

    if (away !== null) {
      const holder = yield* crossBookUpdate(away.seen, input.id, input);

      const seen = yield* tools
        .runHome(caller.sessionId, id, command, input.id)
        .pipe(Effect.mapError(failed));

      const v = resolveVulnerability(seen.book, input.id);

      return v === undefined
        ? yield* rejection("E-STORE", "The record couldn't be read back", "Call vulnerabilities.")
        : updated(v, input, holder);
    }

    const book = yield* tools.run(caller.sessionId, id, command).pipe(Effect.mapError(failed));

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

        yield* finishedElsewhere(tools, caller.sessionId, noLongerFinds);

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
            "Next: Report what you found; the user, or the Lead of the Constellation whose Sweep found it, decides what to dismiss.",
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

const query = (caller: ToolCaller, sessions: SessionTools): BoundTool => ({
  ...sessionTool("vulnerabilities", QUERY, QueryInput, (input) =>
    refusedWithView(
      Effect.gen(function* () {
        const tools = yield* access(sessions);
        const { book } = yield* tools.book(caller.sessionId).pipe(Effect.mapError(failed));
        const { checkout } = input;

        if (checkout !== undefined)
          return yield* readChecked(tools, caller.sessionId, book, { ...input, checkout });

        if (input.id !== undefined)
          return yield* readRecord(tools, caller.sessionId, book, input.id);

        if (input.sweep !== undefined)
          return yield* readSweep(tools, caller.sessionId, book, input.sweep);

        const earlier = yield* tools.earlierHere(caller.sessionId).pipe(Effect.mapError(failed));

        return overview(book, input, undefined, earlier);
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
