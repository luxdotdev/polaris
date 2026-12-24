/** V-523: what one session adds to a book is its own share, however the sessions interleave. */
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  DomainEvent,
  EvidenceAttachment,
  VulnerabilityEvidence,
  VulnerabilityLink,
} from "@polaris/protocol";
import { Schema } from "effect";
import {
  emptyBook,
  foldVulnerabilityEvent,
  isVulnerabilityEvent,
  listed,
  type VulnerabilityBook,
} from "../store/vulnerabilities.ts";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { CODEX, draft, OPUS, Scenario, SONNET, v } from "./decider.testing.ts";
import { measureItemBytes } from "./listSize.ts";
import { sessionShare } from "./sessionShare.ts";

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x523_0001n };

const CALLERS = [OPUS, SONNET, CODEX];

/** Fixed-size bytes a write may leave with the finder; texts and paths go past it. */
const OVERHEAD = 320;

const SESSIONS = CALLERS.flatMap((caller) =>
  VulnerabilityCaller.$is("Agent")(caller) ? [caller.sessionId] : []
);

const write = gen.record({
  by: gen.int(0, CALLERS.length - 1),
  kind: gen.constantFrom(
    "record",
    "fix",
    "proof",
    "link",
    "proposal",
    "suggestion",
    "refind",
    "merge"
  ),
  /** The record it adds to, of those there are. */
  target: gen.int(0, 20),
  /** Few distinct texts and commits, so sessions also add what another already did. */
  size: gen.int(1, 490),
  commit: gen.constantFrom("0a1b2c3d", "1b2c3d4e", "2c3d4e5f"),
});

type Write = {
  readonly by: number;
  readonly kind: string;
  readonly target: number;
  readonly size: number;
  readonly commit: string;
};

const partOf = ({ kind, size, commit }: Write) => {
  const note = "n".repeat(size);

  return {
    evidence:
      kind === "proof"
        ? VulnerabilityEvidence.cases.Proved.make({
            attachments: [EvidenceAttachment.cases.Repro.make({ command: commit, output: note })],
          })
        : null,
    suggestedFix: kind === "suggestion" ? note : null,
    fix: kind === "fix" ? { commit, note } : null,
    proposeDismissal: kind === "proposal" ? ({ reason: "mitigated", note } as const) : null,
    links: kind === "link" ? [VulnerabilityLink.cases.Commit.make({ sha: commit })] : [],
  };
};

const shares = (book: VulnerabilityBook) => SESSIONS.map((id) => sessionShare(book, id));

const total = (book: VulnerabilityBook) =>
  [...book.sweeps.values(), ...listed(book)].reduce((sum, item) => sum + measureItemBytes(item), 0);

const Log = Schema.fromJsonString(Schema.Array(DomainEvent));

/** The book a restarted Daemon folds from `history`, its stored text changed by `edit` first. */
const reloaded = (history: Scenario["history"], edit = (text: string) => text) => {
  const text = edit(Schema.encodeSync(Log)(history.map(({ event }) => event)));

  return Schema.decodeSync(Log)(text).reduce(
    (book, event, n) =>
      isVulnerabilityEvent(event)
        ? foldVulnerabilityEvent(book, event, history[n]!.occurredAt)
        : book,
    emptyBook
  );
};

const sum = (values: ReadonlyArray<number>) => values.reduce((a, b) => a + b, 0);

propTest(
  "no write adds to another session's share, the shares sum to the book, and a reload agrees",
  { maxRuns: 100, timeout: 30_000, ...prOptions },
  property(gen.array(write, { maxLength: 25 }), (writes) => {
    const s = new Scenario();

    for (const caller of CALLERS) expect(s.start(caller)).toBeNull();
    expect(s.record(OPUS, draft("Found 0", "high", "src/0.ts"))).toBeNull();

    for (const [n, one] of writes.entries()) {
      const before = shares(s.book);
      const caller = CALLERS[one.by]!;
      const records = s.book.vulnerabilities.size;

      if (one.kind === "record")
        s.record(caller, draft(`Found ${n + 1}`, "high", `src/${n + 1}.ts`));
      else if (one.kind === "refind")
        s.record(
          caller,
          draft(`Again ${n}`, "high", `src/${"p".repeat(one.size)}.ts`),
          (one.target % records) + 1
        );
      else if (one.kind === "merge")
        s.send(
          caller,
          VulnerabilityCommand.Merge({
            from: v((one.target % records) + 1),
            into: v((one.size % records) + 1),
          })
        );
      else
        s.send(
          caller,
          VulnerabilityCommand.Update({
            vulnerabilityId: v((one.target % records) + 1),
            ...partOf(one),
          })
        );

      const after = shares(s.book);

      // The record's own shape stays the finder's: a credit, a merged id, a tally's row.
      for (const [other, held] of before.entries())
        if (other !== one.by) expect(after[other]! - held).toBeLessThan(OVERHEAD);
      expect(sum(after)).toBe(total(s.book));
    }

    expect(shares(reloaded(s.history))).toEqual(shares(s.book));

    // A log from before parts said who added them still loads, and its shares still sum.
    const unstamped = reloaded(s.history, (text) =>
      text.replaceAll(/,"by":"[^"]*"|"by":"[^"]*",/g, "")
    );

    expect(JSON.stringify([...unstamped.vulnerabilities.values()])).not.toContain('"by"');
    expect(unstamped.vulnerabilities.size).toBe(s.book.vulnerabilities.size);
    expect(sum(shares(unstamped))).toBe(total(unstamped));
  })
);
