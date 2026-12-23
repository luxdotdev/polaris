/** V-416: for any outline, the clip keeps Lead dismissals Severity-first under the cap (ENG-1623). */
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { type Severity, SEVERITY_RANK, VulnerabilityId } from "@polaris/protocol";
import { leadDismissalLines } from "../../constellation/loop/format.ts";
import { pbtRuns, pbtSeed, pbtTimeout } from "../../verification/pbt.ts";
import { clipOutline, TEXT_CAP } from "./statusClip.ts";

const SEVERITIES = ["critical", "high", "medium", "low"] as const;

const TITLE = { critical: "Critical", high: "High", medium: "Medium", low: "Low" } as const;

/** A record's Severity follows from its number, so every list agrees on it. */
const severityOf = (n: number): Severity => SEVERITIES[n % 4]!;

const block = gen.record({
  /** Event lines (`status { since }`) or a Loop in the tree (plain status). */
  since: gen.constantFrom(true, false),
  title: gen.int(0, 20_000),
  ids: gen.array(gen.int(1, 60), { maxLength: 20 }),
  note: gen.int(0, 600),
  /** Ordinary lines after the block, such as Tasks or Logbook notes. */
  filler: gen.array(gen.int(0, 3_000), { maxLength: 30 }),
});

const outlineGen = gen.record({
  name: gen.int(0, 20_000),
  completion: gen.array(gen.int(1, 60), { maxLength: 20 }),
  blocks: gen.array(block, { maxLength: 60 }),
  budget: gen.int(2_000, TEXT_CAP),
});

interface Built {
  readonly outline: string;
  /** Each record's newest list: the completion list is newest, then later blocks. */
  readonly age: ReadonlyMap<string, number>;
  readonly labels: ReadonlyMap<string, string>;
}

const rows = (ids: ReadonlyArray<number>, note: number, indent: string) =>
  leadDismissalLines(
    [...new Set(ids)].map((n) => ({
      id: VulnerabilityId.make(`V-${n}`),
      severity: severityOf(n),
      reason: "mitigated" as const,
      note: `${"n".repeat(note)} ${n}`,
      reopened: false,
    })),
    indent
  );

const build = (input: {
  readonly name: number;
  readonly completion: ReadonlyArray<number>;
  readonly blocks: ReadonlyArray<{
    readonly since: boolean;
    readonly title: number;
    readonly ids: ReadonlyArray<number>;
    readonly note: number;
    readonly filler: ReadonlyArray<number>;
  }>;
}): Built => {
  const age = new Map<string, number>();
  const labels = new Map<string, string>();
  const lines = [`"${"N".repeat(input.name)}" · running · revision 9`, "Lead: lead"];

  input.blocks.forEach((b, i) => {
    if (b.since) {
      lines.push(`${i + 10} · 2026-12-11T00:00:00.000Z · L${i}: round ${i + 1} checked · 0 open.`);
      lines.push(...rows(b.ids, b.note, "  "));
    } else {
      lines.push(`L${i} · "${"T".repeat(b.title)}" · task · running`);
      lines.push("  Loop · round 1 of 3 · until no open vulnerability ≥ Medium");
      lines.push(`  Round ${i + 1} read: 0 open`);
      lines.push(...rows(b.ids, b.note, "    "));
    }

    for (const n of b.ids) {
      age.set(`V-${n}`, i);
      labels.set(`V-${n}`, b.since ? `L${i}: round ${i + 1} checked` : `L${i} round ${i + 1}`);
    }

    for (const n of b.filler) lines.push(`  T${i} · "${"w".repeat(n)}" · task · ready`);
  });

  lines.splice(2, 0, ...rows(input.completion, 10, ""));

  for (const n of input.completion) {
    age.set(`V-${n}`, Number.MAX_SAFE_INTEGER);
    labels.set(`V-${n}`, "completion");
  }

  return { outline: lines.join("\n"), age, labels };
};

const SHOWN = /^ {2}(\S.*) · (V-\d+) \((Critical|High|Medium|Low)[,)]/gm;

const rank = (id: string) => SEVERITY_RANK[severityOf(Number(id.slice(2)))];

const countText = (ids: ReadonlyArray<string>) =>
  SEVERITIES.flatMap((s) => {
    const n = ids.filter((id) => severityOf(Number(id.slice(2))) === s).length;

    return n > 0 ? [`${n} ${TITLE[s]}`] : [];
  }).join(", ");

const RUNS = pbtRuns(100);

propTest(
  "V-416: the clipped outline stays under its budget and keeps dismissals Severity-first, newest first, with a per-Severity cut line",
  { maxRuns: RUNS, timeout: pbtTimeout(RUNS, 50), ...pbtSeed() },
  property(outlineGen, (input) => {
    const { outline, age, labels } = build(input);
    const text = clipOutline(outline, input.budget);

    expect(text.length).toBeLessThanOrEqual(input.budget);

    if (age.size === 0) return;

    const rows = [...text.matchAll(SHOWN)];
    const shown = rows.map((match) => match[2]!);
    const cut = [...age.keys()].filter((id) => !shown.includes(id));

    expect(text).toContain(`Dismissed by the lead, not the user (${age.size}):\n`);
    expect(new Set(shown).size).toBe(shown.length);

    expect(shown.length).toBeGreaterThan(0);
    expect(rows.map((match) => match[1])).toEqual(shown.map((id) => labels.get(id)));

    for (const [i, next] of shown.slice(1).entries()) {
      const previous = shown[i]!;
      expect(rank(previous)).toBeLessThanOrEqual(rank(next));

      if (rank(previous) === rank(next))
        expect(age.get(previous)!).toBeGreaterThanOrEqual(age.get(next)!);
    }

    for (const c of cut)
      for (const s of shown) {
        // A cut record never outranks a shown one, and within a Severity is never newer.
        expect(rank(c)).toBeGreaterThanOrEqual(rank(s));

        if (rank(c) === rank(s)) expect(age.get(c)!).toBeLessThanOrEqual(age.get(s)!);
      }

    if (cut.length > 0)
      expect(text).toContain(
        `  … and ${cut.length} more cut to stay under ${TEXT_CAP} characters (${countText(cut)}): `
      );
    else expect(text).not.toContain("more cut to stay under");
  })
);
