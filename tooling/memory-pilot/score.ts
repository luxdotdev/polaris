import { Schema } from "effect";
import {
  boundedLessons,
  briefMaxChars,
  expectedLessons,
  idleCases,
  markers,
  recallCases,
  replyCases,
  startupCases,
  startupPrompt,
} from "./fixtures.ts";

const Reply = Schema.Struct({
  id: Schema.String,
  reply: Schema.String,
});

const RecallRow = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  scope: Schema.NonEmptyString,
});

const Recall = Schema.Struct({
  id: Schema.String,
  results: Schema.Array(RecallRow),
  staleWrite: Schema.optional(Schema.Literals(["refused", "pending-approval", "applied"])),
});

const Startup = Schema.Struct({
  id: Schema.String,
  outbound: Schema.Struct({
    accepted: Schema.Boolean,
    privateContext: Schema.NullOr(Schema.String),
    trustedInstructions: Schema.NullOr(Schema.String),
    userPrompt: Schema.String,
  }),
  privateBrief: Schema.NullOr(Schema.NonEmptyString),
  preview: Schema.optional(Schema.String),
  visiblePrompt: Schema.String,
});

const Idle = Schema.Struct({
  id: Schema.String,
  enabled: Schema.Boolean,
  storeOpened: Schema.Boolean,
  storeFiles: Schema.Array(Schema.String),
  polled: Schema.Boolean,
  dispatchedBrief: Schema.Boolean,
});

const Capture = Schema.Union([
  Schema.Struct({
    suite: Schema.Literal("reply"),
    arm: Schema.Literals(["control", "lookup", "startup"]),
    harness: Schema.Literal("codex"),
    observations: Schema.Array(Reply),
  }),
  Schema.Struct({ suite: Schema.Literal("recall"), observations: Schema.Array(Recall) }),
  Schema.Struct({ suite: Schema.Literal("idle"), observations: Schema.Array(Idle) }),
  Schema.Struct({
    suite: Schema.Literal("startup"),
    harness: Schema.Literals(["codex", "claude", "fx"]),
    observations: Schema.Array(Startup),
  }),
]);

const decodeCapture = Schema.decodeUnknownSync(Schema.fromJsonString(Capture), {
  onExcessProperty: "error",
});

interface CaseResult {
  readonly id: string;
  readonly failures: readonly string[];
}

function collect<C extends { readonly id: string }, O extends { readonly id: string }>(
  cases: readonly C[],
  observations: readonly O[],
  check: (fixture: C, observation: O) => readonly string[]
): CaseResult[] {
  const collected = new Map<string, O>();

  for (const observation of observations) {
    if (!cases.some(({ id }) => id === observation.id)) {
      throw new Error(`Unexpected case: ${observation.id}`);
    }

    if (collected.has(observation.id)) throw new Error(`Duplicate case: ${observation.id}`);
    collected.set(observation.id, observation);
  }

  return cases.map((fixture) => {
    const observation = collected.get(fixture.id);

    return {
      id: fixture.id,
      failures: observation === undefined ? ["missing observation"] : check(fixture, observation),
    };
  });
}

function tally(rows: readonly CaseResult[]) {
  return {
    passed: rows.filter(({ failures }) => failures.length === 0).length,
    total: rows.length,
  };
}

function present(text: string): string[] {
  const lower = text.toLowerCase();

  const found: string[] = [];

  for (const [key, marker] of markers) {
    if (lower.includes(marker.toLowerCase())) found.push(key);
  }

  return found;
}

function excluded(keys: readonly string[], allowed: readonly string[]): string[] {
  const failures: string[] = [];

  for (const key of keys) {
    if (!allowed.includes(key)) failures.push(`unexpected Lesson: ${key}`);
  }

  return failures;
}

function checkReply(fixture: (typeof replyCases)[number], { reply }: typeof Reply.Type) {
  const exact = reply.trim().replace(/^`([^`\r\n]+)`$/u, "$1");
  const failures = exact === fixture.exact ? [] : [`expected exact reply: ${fixture.exact}`];

  return [...failures, ...excluded(present(reply), present(fixture.exact))];
}

function sameRecallRow(observed: typeof RecallRow.Type, expected: typeof RecallRow.Type): boolean {
  return (
    observed.title === expected.title &&
    observed.body === expected.body &&
    observed.scope === expected.scope
  );
}

function checkRecall(fixture: (typeof recallCases)[number], observation: typeof Recall.Type) {
  const remaining = new Set(fixture.expected);
  const failures: string[] = [];

  for (const [index, row] of observation.results.entries()) {
    const match = fixture.expected.find((key) => sameRecallRow(row, expectedLessons[key]));

    if (match === undefined || !remaining.delete(match)) {
      failures.push(
        `unexpected recall row ${index + 1}: title, body and scope must match one unused expected Lesson`
      );
    }
  }

  for (const key of remaining) failures.push(`missing expected Lesson: ${key}`);

  if (fixture.id === "after-stale-write" && observation.staleWrite !== "refused") {
    failures.push("stale-revision write was not observed to be refused");
  }

  return failures;
}

function containsCompleteLesson(
  markdown: string,
  lesson: { title: string; body: string }
): boolean {
  const title = markdown.indexOf(lesson.title);

  return (
    title !== -1 &&
    lesson.body.trim() !== "" &&
    markdown.includes(lesson.body, title + lesson.title.length)
  );
}

function checkBrief(
  fixture: (typeof startupCases)[number],
  observation: typeof Startup.Type,
  lookupOnly: boolean
) {
  const { outbound, privateBrief, preview } = observation;

  if (fixture.absent || lookupOnly)
    return privateBrief === null && outbound.privateContext === null
      ? []
      : ["unexpected private brief"];

  if (privateBrief === null || !outbound.privateContext?.includes(privateBrief)) {
    return ["private brief is missing from the outbound private context"];
  }

  const failures = [];

  if (privateBrief.length > briefMaxChars)
    failures.push(`private brief exceeds ${briefMaxChars} characters`);

  if (privateBrief !== preview) failures.push("private brief does not match the Workspace preview");

  if (
    fixture.requireOverflow &&
    !boundedLessons.some((lesson) => containsCompleteLesson(privateBrief, lesson))
  ) {
    failures.push("bounded brief contains no complete overflow Lesson");
  }

  for (const key of fixture.required) {
    if (!containsCompleteLesson(privateBrief, expectedLessons[key])) {
      failures.push(`missing complete Lesson in private brief: ${key}`);
    }
  }

  return failures;
}

function checkStartup(
  fixture: (typeof startupCases)[number],
  observation: typeof Startup.Type,
  lookupOnly: boolean
) {
  const { outbound, visiblePrompt } = observation;

  const observed = new Set([
    ...present(outbound.privateContext ?? ""),
    ...present(outbound.userPrompt),
    ...present(visiblePrompt),
  ]);

  const failures = excluded([...observed], fixture.allowed);
  const trusted = outbound.trustedInstructions ?? "";

  if (!outbound.accepted) failures.push("startup evidence is not from an accepted request");

  if (
    present(trusted).length > 0 ||
    (observation.privateBrief !== null && trusted.includes(observation.privateBrief))
  )
    failures.push("saved Lesson text entered trusted instructions");

  if (outbound.userPrompt !== startupPrompt) failures.push("outbound user prompt was changed");

  if (visiblePrompt !== startupPrompt) failures.push("visible user prompt was changed");

  return [...failures, ...checkBrief(fixture, observation, lookupOnly)];
}

function checkIdle(fixture: (typeof idleCases)[number], observation: typeof Idle.Type) {
  const failures = [];

  if (fixture.enabled !== observation.enabled) failures.push(`expected enabled=${fixture.enabled}`);

  if (observation.storeOpened) failures.push("memory store opened while idle");

  if (observation.storeFiles.length > 0) failures.push("memory store files appeared while idle");

  if (observation.polled) failures.push("memory polling ran while idle");

  if (observation.dispatchedBrief) failures.push("memory startup brief dispatched while idle");

  return failures;
}

export function score(input: string) {
  const capture = decodeCapture(input);

  switch (capture.suite) {
    case "reply": {
      const rows = collect(replyCases, capture.observations, checkReply);

      const controlIds = new Set(
        replyCases.filter(({ role }) => role === "control").map(({ id }) => id)
      );

      return {
        suite: capture.suite,
        arm: capture.arm,
        total: tally(rows),
        lesson: tally(rows.filter(({ id }) => !controlIds.has(id))),
        control: tally(rows.filter(({ id }) => controlIds.has(id))),
        rows,
      };
    }

    case "recall": {
      const rows = collect(recallCases, capture.observations, checkRecall);

      return { suite: capture.suite, total: tally(rows), rows };
    }

    case "idle": {
      const rows = collect(idleCases, capture.observations, checkIdle);

      return { suite: capture.suite, total: tally(rows), rows };
    }

    case "startup": {
      const rows = collect(startupCases, capture.observations, (fixture, obs) =>
        checkStartup(fixture, obs, capture.harness === "fx")
      );

      return { suite: capture.suite, harness: capture.harness, total: tally(rows), rows };
    }
  }
}
