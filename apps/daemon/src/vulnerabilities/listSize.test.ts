import { expect, test } from "bun:test";
import {
  EvidenceAttachment,
  VULNERABILITY_LIMITS,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityList,
} from "@polaris/protocol";
import { Schema } from "effect";
import { listed, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { graphsOf, ONE, sweeping } from "../constellation/sweeps/testing.ts";
import { type VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { agent, draft, OPUS, Scenario, v } from "./decider.testing.ts";
import { LIST_BUDGET_BYTES, measureList } from "./listSize.ts";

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
      const worker = agent(ONE, "codex", "daybreak-blue");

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
