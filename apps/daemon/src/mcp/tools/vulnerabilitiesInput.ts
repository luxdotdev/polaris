/** What the Vulnerability tools take, and how it becomes the decider's commands (ADR 0123). */
import {
  Cwe,
  DismissalReason,
  EvidenceAttachment,
  type SessionId,
  Severity,
  VULNERABILITY_LIMITS,
  type VulnerabilityDraft,
  VulnerabilityEvidence,
  VulnerabilityId,
  VulnerabilityLink,
  VulnerabilityLocation,
} from "@polaris/protocol";
import type { ConstellationRejected } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { type LeadCommand, VulnerabilityCommand } from "../../vulnerabilities/commands.ts";
import { rejection } from "./shared.ts";

const LIMIT = VULNERABILITY_LIMITS;

const Title = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(LIMIT.title));

export const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(LIMIT.text));

export const Line = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(LIMIT.line));

const LineNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

const LocationInput = Schema.Struct({
  path: Schema.optionalKey(Line),
  startLine: Schema.optionalKey(LineNumber),
  endLine: Schema.optionalKey(LineNumber),
  service: Schema.optionalKey(Line),
  route: Schema.optionalKey(Line),
}).annotate({
  description:
    'Code: { path, startLine?, endLine? } with path relative to the workspace. Or a running Service: { service, route? } with route like "POST /api/users/:id".',
});

const ProofInput = Schema.Struct({
  test: Schema.optionalKey(Line),
  name: Schema.optionalKey(Line),
  command: Schema.optionalKey(Line),
  output: Schema.optionalKey(Text),
  transcript: Schema.optionalKey(Text),
}).annotate({
  description:
    "One thing that shows the flaw happening: a failing test { test: path, name? }, a reproduction { command, output }, or a transcript excerpt { transcript }.",
});

const Proof = Schema.Array(ProofInput).check(Schema.isMaxLength(LIMIT.attachments)).annotate({
  description:
    "Evidence that it happens. With proof the Vulnerability is Proved; without, it is Reasoned from the code.",
});

export const RecordInput = Schema.Struct({
  title: Title,
  severity: Severity,
  locations: Schema.NonEmptyArray(LocationInput).check(Schema.isMaxLength(LIMIT.locations)),
  description: Text,
  attackScenario: Text,
  suggestedFix: Schema.optionalKey(Text),
  proof: Schema.optionalKey(Proof),
  cwe: Schema.optionalKey(Cwe),
  code: Schema.optionalKey(Text).annotate({
    description:
      "The flagged code, verbatim. It lets a later record of the same flaw match this one under another title.",
  }),
  known: Schema.optionalKey(VulnerabilityId).annotate({
    description: "The id of a recorded Vulnerability this is, when you found it again.",
  }),
});

export const UpdateInput = Schema.Struct({
  id: VulnerabilityId.annotate({
    description: "The recorded Vulnerability to add to (V-1); leave the new-record fields out.",
  }),
  proof: Schema.optionalKey(Proof),
  suggestedFix: Schema.optionalKey(Text),
  fix: Schema.optionalKey(
    Schema.Struct({
      commit: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/i))),
      note: Schema.optionalKey(Text),
    }).annotate({
      description:
        "You fixed it in this session. It stays Open until a later Sweep on a different harness or model no longer finds it.",
    })
  ),
  proposeDismissal: Schema.optionalKey(
    Schema.Struct({ reason: DismissalReason, note: Text }).annotate({
      description:
        "Propose that it be dismissed: the user, or the Lead of the Constellation whose Sweep found it, decides. You can't dismiss it yourself.",
    })
  ),
  commits: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/i)))
      .check(Schema.isMaxLength(LIMIT.attachments))
      .annotate({
        description: "Related commits that are not your fix (use fix.commit for that).",
      })
  ),
  duplicateOf: Schema.optionalKey(VulnerabilityId).annotate({
    description:
      "This is the same flaw as that one: merge it into it. Pass it with id alone. Refused while your paired Sweep's review runs.",
  }),
});

/** `all`, `workspace`, or a book's handle as `vulnerabilities { checkout: "all" }` lists it (ADR 0146). */
export const CheckoutInput = Schema.String.check(
  Schema.isPattern(/^(all|workspace|S-[1-9]\d*)$/, {
    expected:
      '"all", "workspace", or a checkout\'s handle: the id of a Sweep run there, such as "S-12" (vulnerabilities { checkout: "all" } lists them)',
  })
).annotate({
  description:
    'Another checkout\'s records instead of your own: "all" for every checkout of this workspace with the books that hold them, "workspace" for the workspace directory, or a book as "all" lists it ("S-12"). Leave it out for your own checkout.',
});

/**
 * What a Lead's `vulnerability_dismiss` takes (ADR 0146): `reason` dismisses, `agreePreExisting`
 * agrees with the label (ADR 0129), never both. The Lead itself is never input.
 */
export const LeadDismissInput = Schema.Struct({
  id: VulnerabilityId.annotate({ description: "The Open Vulnerability to decide on (V-12)." }),
  reason: Schema.optionalKey(
    DismissalReason.annotate({
      description:
        "To dismiss it: false-positive (not a flaw), mitigated (something else stops it), used-in-tests (only test code reaches it) or wont-fix (a flaw the user accepts).",
    })
  ),
  agreePreExisting: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Instead of reason: you agree with its pre-existing label. It stays Open and leaves your Loop's count.",
    })
  ),
  note: Text.annotate({
    description:
      "Why, from what you verified yourself: the user reads it beside the record and in the Loop's exit report.",
  }),
});

const CoverageInput = Schema.Array(Line).check(Schema.isMaxLength(LIMIT.coverage));

export const FinishInput = Schema.Struct({
  clean: CoverageInput.annotate({
    description:
      "What you checked and found nothing in: paths, Services or areas, one per entry (up to 200 entries, 8,000 characters total).",
  }),
  notChecked: CoverageInput.annotate({
    description:
      "What in the Sweep's scope you did not check (up to 200 entries, 8,000 characters total).",
  }),
  noLongerFinds: Schema.optionalKey(
    Schema.Array(VulnerabilityId).check(Schema.isMaxLength(LIMIT.coverage)).annotate({
      description:
        "Earlier Open Vulnerabilities in your scope you looked for and no longer find (up to 200 ids).",
    })
  ),
});

type Parsed<A> = Effect.Effect<A, ConstellationRejected>;

const bad = (message: string, fix: string) => Effect.fail(rejection("E-INPUT", message, fix));

/** What the Lead asked for: exactly one of a dismissal's reason and an agreement. */
export const leadCommandOf = (input: typeof LeadDismissInput.Type): Parsed<LeadCommand> => {
  const { id: vulnerabilityId, reason, agreePreExisting, note } = input;

  if (reason !== undefined && agreePreExisting === undefined)
    return Effect.succeed(VulnerabilityCommand.Dismiss({ vulnerabilityId, reason, note }));

  if (reason === undefined && agreePreExisting !== undefined)
    return Effect.succeed(VulnerabilityCommand.AgreePreExisting({ vulnerabilityId, note }));

  return bad(
    "Give reason or agreePreExisting, one of them",
    "Use { id, reason, note } to dismiss it, or { id, agreePreExisting: true, note } to agree it is pre-existing and leave it Open."
  );
};

const linesOf = (
  input: typeof LocationInput.Type
): Parsed<{ readonly start: number; readonly end: number } | null> => {
  if (input.startLine === undefined)
    return input.endLine === undefined
      ? Effect.succeed(null)
      : bad("A location with endLine needs startLine", "Give startLine, or leave both out.");
  const end = input.endLine ?? input.startLine;

  return end >= input.startLine
    ? Effect.succeed({ start: input.startLine, end })
    : bad("A location's endLine is before its startLine", "Give lines as they stand, 1-based.");
};

const locationOf = (input: typeof LocationInput.Type): Parsed<VulnerabilityLocation> => {
  if (input.path !== undefined && input.service === undefined)
    return Effect.map(linesOf(input), (lines) =>
      VulnerabilityLocation.cases.Code.make({ path: input.path ?? "", lines })
    );

  if (input.service !== undefined && input.path === undefined)
    return Effect.succeed(
      VulnerabilityLocation.cases.Route.make({ service: input.service, route: input.route ?? null })
    );

  return bad(
    "Each location is code or a Service, not both and not neither",
    'Use { "path": "src/a.ts", "startLine": 10, "endLine": 14 } or { "service": "api", "route": "POST /login" }.'
  );
};

const attachmentOf =
  (sessionId: SessionId) =>
  (input: typeof ProofInput.Type): Parsed<EvidenceAttachment> => {
    if (input.test !== undefined)
      return Effect.succeed(
        EvidenceAttachment.cases.Test.make({ path: input.test, name: input.name ?? null })
      );

    if (input.command !== undefined && input.output !== undefined)
      return Effect.succeed(
        EvidenceAttachment.cases.Repro.make({ command: input.command, output: input.output })
      );

    if (input.transcript !== undefined)
      return Effect.succeed(
        EvidenceAttachment.cases.Transcript.make({
          sessionId,
          turnId: null,
          excerpt: input.transcript,
        })
      );

    return bad(
      "Each proof is a test, a reproduction or a transcript excerpt",
      'Use { "test": "src/a.test.ts" }, { "command": "curl …", "output": "…" } or { "transcript": "…" }.'
    );
  };

/** Proved by what `proof` shows; null when it shows nothing. */
export const provedBy = (
  sessionId: SessionId,
  proof: typeof Proof.Type | undefined
): Parsed<VulnerabilityEvidence | null> =>
  Effect.map(Effect.forEach(proof ?? [], attachmentOf(sessionId)), ([first, ...rest]) =>
    first === undefined
      ? null
      : VulnerabilityEvidence.cases.Proved.make({ attachments: [first, ...rest] })
  );

export const draftOf = (sessionId: SessionId, input: typeof RecordInput.Type) =>
  Effect.gen(function* () {
    const [first, ...rest] = yield* Effect.forEach(input.locations, locationOf);
    const evidence = yield* provedBy(sessionId, input.proof);

    const draft: VulnerabilityDraft = {
      title: input.title,
      severity: input.severity,
      // The input schema takes at least one location.
      locations: [
        first ?? VulnerabilityLocation.cases.Code.make({ path: ".", lines: null }),
        ...rest,
      ],
      description: input.description,
      attackScenario: input.attackScenario,
      suggestedFix: input.suggestedFix ?? null,
      evidence: evidence ?? VulnerabilityEvidence.cases.Reasoned.make({}),
      cwe: input.cwe ?? null,
    };

    return draft;
  });

export const commitLinks = (commits: ReadonlyArray<string> | undefined) =>
  (commits ?? []).map((sha) => VulnerabilityLink.cases.Commit.make({ sha }));

/** `duplicateOf` stands alone: one call, one command. */
export const updateKind = (input: typeof UpdateInput.Type) => {
  const { id: _id, duplicateOf, ...fields } = input;

  if (duplicateOf === undefined) return Effect.succeed({ kind: "update" as const });

  return Object.keys(fields).length === 0
    ? Effect.succeed({ kind: "merge" as const, into: duplicateOf })
    : bad(
        "duplicateOf goes in a call of its own",
        "Call vulnerability_record once with { id, duplicateOf }, and again for the rest."
      );
};
