import { expect, test } from "bun:test";
import {
  EvidenceAttachment,
  VULNERABILITY_LIMITS,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityList,
} from "@polaris/protocol";
import { Effect, Result, Schema } from "effect";
import {
  foldVulnerabilityEvent,
  isVulnerabilityEvent,
  listed,
  patchVulnerability,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import { pairedSweeps } from "../constellation/sweeps/index.ts";
import { graphsOf, ONE, sweeping, TWO } from "../constellation/sweeps/testing.ts";
import { type VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { agent, draft, OPUS, Scenario, v, WORKSPACE } from "./decider.testing.ts";
import { decide, type Deciding } from "./decider.ts";
import { LIST_BUDGET_BYTES, measureList } from "./listSize.ts";
import { projectPairBook } from "./pairBook.ts";

/** Control characters: each one six bytes as JSON, the worst a text can expand. */
const escaped = "\u0001".repeat(VULNERABILITY_LIMITS.text);

/** The `n`th record, every text at V1's limit and escaped. */
const heavy = (n: number) => ({
  ...draft(`Flaw ${n}`, "high", `src/flaw-${n}.ts`),
  description: escaped,
  attackScenario: escaped,
  suggestedFix: escaped,
});

const encodeList = Schema.encodeSync(VulnerabilityList);

/** The book's list as the feed's snapshot writes it, in bytes: built whole, so only small books. */
const written = (book: VulnerabilityBook) =>
  Buffer.byteLength(
    JSON.stringify(
      encodeList(
        new VulnerabilityList({ vulnerabilities: listed(book), sweeps: [...book.sweeps.values()] })
      )
    )
  );

test("it counts what JSON.stringify writes, escapes and UTF-8 included", () => {
  const s = new Scenario();
  s.start(OPUS);

  for (const [n, text] of [
    'Quotes " and \\ backslashes, tab\there, newline\nhere',
    "Control \u0000\u001f and DEL \u007f",
    "Accents é, CJK 中文, emoji 😀, a lone surrogate \ud800 and \udc00",
  ].entries())
    s.record(OPUS, { ...draft(text, "high", `src/${n}.ts`), description: text });

  expect(measureList(s.book)).toEqual({ bytes: written(s.book), within: true, counted: 4 });
});

test("it stops at the first record past the budget, and inside its text", () => {
  const s = new Scenario();
  s.start(OPUS);

  for (let n = 0; n < 20; n += 1) s.record(OPUS, heavy(n));

  const whole = measureList(s.book);
  const budget = 1000;
  // Copies, so no size is known yet: each record is counted afresh.
  const fresh = new Map([...s.book.vulnerabilities].map(([id, x]) => [id, new Vulnerability(x)]));
  const cut = measureList({ ...s.book, vulnerabilities: fresh }, budget);

  expect(whole).toMatchObject({ within: true, counted: 21 });
  expect(cut).toMatchObject({ within: false, counted: 1 });
  // At most one escaped character (six bytes) past it: not the record's 144 KB.
  expect(cut.bytes).toBeGreaterThan(budget);
  expect(cut.bytes).toBeLessThanOrEqual(budget + 6);
});

/** An agent with a Sweep running: one of no pair, or the worker of one pair of paired Sweeps. */
const SWEEPERS: ReadonlyArray<readonly [string, () => readonly [Scenario, VulnerabilityCaller]]> = [
  [
    "an agent",
    () => {
      const s = new Scenario();
      s.start(OPUS);

      return [s, OPUS];
    },
  ],
  [
    "a paired worker",
    () => {
      const s = new Scenario();
      const worker = agent(ONE, "codex", "gpt-6-sol");

      s.graphs = graphsOf(sweeping());
      s.start(worker);

      return [s, worker];
    },
  ],
];

test.each(SWEEPERS)("%s's record or update that would pass the budget is refused", (_, make) => {
  const [s, caller] = make();
  let refused: string | null = null;
  let n = 0;

  for (; refused === null && n < 100; n += 1) refused = s.record(caller, heavy(n));

  expect(refused).toBe("E-TOO-LARGE");
  expect(listed(s.book)).toHaveLength(n - 1);
  expect(measureList(s.book).within).toBe(true);

  const transcript = EvidenceAttachment.cases.Transcript.make({
    sessionId: null,
    turnId: null,
    excerpt: escaped,
  });

  const proof = VulnerabilityEvidence.cases.Proved.make({
    attachments: [
      transcript,
      ...Array.from({ length: VULNERABILITY_LIMITS.attachments - 1 }, () => transcript),
    ],
  });

  const growing = VulnerabilityCommand.Update({
    vulnerabilityId: v(1),
    evidence: proof,
    suggestedFix: null,
    fix: null,
    proposeDismissal: null,
    links: [],
  });

  expect(s.send(caller, growing)).toBe("E-TOO-LARGE");
  expect(LIST_BUDGET_BYTES).toBe(8 * 1024 * 1024);
});

const fixUpdate = VulnerabilityCommand.Update({
  vulnerabilityId: v(1),
  fix: { commit: "abc1234", note: "Checked the new configuration. ".repeat(50) },
  evidence: null,
  suggestedFix: null,
  proposeDismissal: null,
  links: [],
});

const budgetFixture = (sibling: "none" | "confirming" | "running") => {
  const s = new Scenario();
  const first = agent(ONE, "codex", "gpt-6-sol");
  const caller = agent(TWO, "claude", "claude-mythos-5-2");

  s.start(OPUS);
  s.record(OPUS, draft("Earlier finding"));
  s.finish(OPUS);
  s.fix(OPUS, 1);
  s.graphs = graphsOf(sweeping());

  if (sibling === "confirming") s.sweep(first, [1]);

  if (sibling === "running") s.start(first);

  const paired = pairedSweeps(s.graphs, TWO);
  const projection = projectPairBook(paired.visibility, s.book, s.book.sweeps, s.history);
  const at = "2026-12-04T10:02:00.000Z";

  const fixture: Deciding = {
    book: s.book,
    workspaceId: WORKSPACE,
    paired,
    caller,
    at,
    projection,
    sameChain: s.sameChain,
  };

  const events = Effect.runSync(decide(fixture, fixUpdate)).filter(isVulnerabilityEvent);

  const fold = (book: VulnerabilityBook) =>
    events.reduce((before, event) => foldVulnerabilityEvent(before, event, at), book);

  // Padding is a persisted row, not input to the command under test.
  const pad = (description: string) => patchVulnerability(s.at(1), { id: v(2), description });

  const padded = (book: VulnerabilityBook, padding: Vulnerability): VulnerabilityBook => ({
    ...book,
    vulnerabilities: new Map([...book.vulnerabilities, [padding.id, padding]]),
  });

  expect(s.at(1).status).toBe(sibling === "confirming" ? "fixed" : "open");
  expect(projection.book.vulnerabilities.get(v(1))?.status).toBe("open");

  return (bytes: number) => {
    const empty = written(fold(padded(projection.book, pad(""))));
    const padding = pad("x".repeat(bytes - empty));
    const book = padded(s.book, padding);
    const visible = padded(projection.book, padding);

    expect(written(fold(visible))).toBe(bytes);

    const outcome = Effect.runSync(
      Effect.result(
        decide({ ...fixture, book, projection: { ...projection, book: visible } }, fixUpdate)
      )
    );

    return {
      storedBytes: measureList(fold(book), Number.MAX_SAFE_INTEGER).bytes,
      refusal: Result.isSuccess(outcome)
        ? null
        : {
            code: outcome.failure.code,
            message: outcome.failure.message,
            fix: outcome.failure.fix,
          },
    };
  };
};

test.each([-1, 0, 1])(
  "a held confirmation doesn't change the result at the cap plus %i byte",
  (offset) => {
    const bytes = LIST_BUDGET_BYTES + offset;
    const ordinary = budgetFixture("none")(bytes);
    const held = budgetFixture("confirming")(bytes);

    expect(ordinary.storedBytes).toBe(bytes);
    expect(held.storedBytes).toBeLessThan(LIST_BUDGET_BYTES);
    expect(ordinary.refusal?.code ?? null).toBe(offset > 0 ? "E-TOO-LARGE" : null);
    expect(held.refusal).toEqual(ordinary.refusal);
  }
);

test("a paired budget refusal is identical for a stored-only or a visible overflow", () => {
  const storedOnly = budgetFixture("running")(LIST_BUDGET_BYTES);
  const visibleOnly = budgetFixture("confirming")(LIST_BUDGET_BYTES + 1);

  expect(storedOnly.storedBytes).toBeGreaterThan(LIST_BUDGET_BYTES);
  expect(visibleOnly.storedBytes).toBeLessThan(LIST_BUDGET_BYTES);
  expect(storedOnly.refusal?.code).toBe("E-TOO-LARGE");
  expect(visibleOnly.refusal).toEqual(storedOnly.refusal);
});
