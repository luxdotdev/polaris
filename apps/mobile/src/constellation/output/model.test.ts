import { describe, expect, test } from "bun:test";
import {
  AttemptId,
  ConstellationQuestion,
  OpenQuestion,
  TurnId,
  WorkerActivity,
  WorkerLiveness,
} from "@polaris/protocol";
import { withLiveness } from "../useConstellation.ts";
import { indexBuilds } from "./graphIndex.ts";
import {
  askOf,
  checksMark,
  claimOf,
  openedParts,
  outputView,
  reuseRows,
  reveal,
  rowIndexOf,
  stripOf,
  taskDetail,
  type Viewer,
} from "./model.ts";
import { B3_SUMMARY, largeConstellation, paperConstellation } from "./paper.testing.ts";

const NOW = Date.parse("2026-12-15T14:00:00Z");

const source = paperConstellation(NOW);

const lead: Viewer = { role: "lead", sessionId: "lead", taskId: null };

const worker: Viewer = { role: "worker", sessionId: "A3-worker", taskId: "A3" };

const taskRow = (view: ReturnType<typeof outputView>, id: string) => {
  const row = view.rows.find((r) => r.kind !== "group" && r.kind !== "loop" && r.id === id);

  if (row === undefined || row.kind !== "task") throw new Error(`no row ${id}`);

  return row;
};

describe("outputView", () => {
  test("the Lead's header reads as the Desktop App's, its chip the first claim handed over", () => {
    const view = outputView(source, lead, "Release train", NOW);

    expect(view.ledBy).toBe("led by this session");
    expect(view.accepted).toBe("5/12 accepted");
    expect(view.runtime).toBe("1h 12m");
    expect(view.attention).toEqual({ taskId: "B3", text: "B3's claim handed to you" });
    expect(view.initial).toBe("B3");
  });

  test("a worker's Output opens on its own Task and is led by the Lead by name", () => {
    const view = outputView(source, worker, "Release train", NOW);

    expect(view.ledBy).toBe("led by Release train");
    expect(view.initial).toBe("A3");
  });

  test("a working row's state word carries how long it has run; a gate's, what it waits on", () => {
    const view = outputView(source, lead, null, NOW);

    expect(taskRow(view, "A3").stateWord).toBe("working · 1h");
    expect(taskRow(view, "A3").second).toBeNull();
    expect(taskRow(view, "C4").stateWord).toBe("after C3");
  });

  test("the strip has a segment per Task, folded groups included", () => {
    const folded = outputView(source, lead, null, NOW, new Map([["settings", false]]));

    expect(folded.rows.some((r) => r.kind === "task" && r.id === "A1")).toBe(false);
    const ids = folded.strip.kind === "segments" ? folded.strip.segments.map((s) => s.id) : [];

    expect(ids).toContain("A1");
    expect(ids).toHaveLength(12);
  });

  test("a gate whose dependencies no longer block it reads ready, not after them", () => {
    const view = outputView(
      paperConstellation(NOW, false, false, { ready: ["C4"] }),
      lead,
      null,
      NOW
    );

    expect(taskRow(view, "C4").stateWord).toBe("ready");
  });

  test("a Loop is a row where it was declared, with its round", () => {
    const looped = paperConstellation(NOW, false, true);

    const rows = outputView(looped, lead, null, NOW).rows;
    const at = rows.findIndex((r) => r.kind === "loop");
    const review = rows.findIndex((r) => r.kind === "group" && r.name === "review");

    // Declared third, after the groups of A1 and B1 and before the one C2 opens.
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(review);

    expect(rows[at]).toEqual({
      kind: "loop",
      id: "S1",
      title: "Relay pairing",
      round: "round 2 of 3",
      chip: {
        parts: [{ text: "until every check on the round's claims passes", code: false }],
        met: false,
        notMet: false,
      },
    });
  });
});

describe("an open row", () => {
  test("a handed claim shows its summary for the verdict", () => {
    const row = taskRow(outputView(source, lead, null, NOW), "B3");

    expect(claimOf(source, row)).toEqual({ summary: B3_SUMMARY, handed: true, question: null });
  });

  test("a working Task shows its Attempt, worker, branch and what it unblocks (MR-3c)", () => {
    expect(taskDetail(source, "A3", worker)).toEqual([
      { label: "Attempt", value: "1" },
      { label: "Worker", value: "this session · Claude Code" },
      { label: "Branch", value: "A3" },
      { label: "Unblocks", value: "A4" },
    ]);
  });
});

describe("a narrow row's checks mark", () => {
  const check = (result: "passed" | "failed" | "reported") => ({ label: result, result });

  test.each([
    ["every check passed", [check("passed"), check("passed")], "passed"],
    ["one only reported", [check("passed"), check("reported")], "reported"],
    ["all reported without an exit code", [check("reported")], "reported"],
    ["none at all", [], "reported"],
    ["one failed", [check("passed"), check("reported"), check("failed")], "failed"],
  ] as const)("%s", (_, checks, mark) => {
    expect(checksMark(checks)).toBe(mark);
  });
});

const question = (attemptId: string, text: string) =>
  new OpenQuestion({
    attemptId: AttemptId.make(attemptId),
    question: new ConstellationQuestion({ id: "q1", to: "user", text, blocking: true }),
    askedAt: new Date(NOW).toISOString(),
  });

const withQuestion = (attemptId: string, text: string) =>
  paperConstellation(NOW, false, false, { openQuestions: [question(attemptId, text)] });

describe("Needs you", () => {
  test("a jump into a folded group unfolds it, so the target has a row to scroll to", () => {
    const folded = new Map([["hosts", false]]);

    expect(rowIndexOf(outputView(source, lead, null, NOW, folded).rows, "B3")).toBe(-1);
    const opened = reveal(source, folded, "B3");

    expect(rowIndexOf(outputView(source, lead, null, NOW, opened).rows, "B3")).toBeGreaterThan(0);
  });

  test("a worker's question to the user is the chip, and its open row says what it asks and where", () => {
    const asked = withQuestion("A3-a1", "Which base should I use?");
    const view = outputView(asked, lead, null, NOW);

    expect(view.attention).toEqual({ taskId: "A3", text: "A3 asks you" });
    expect(askOf(asked, "A3")).toEqual({
      text: "Which base should I use?",
      attemptId: "A3-a1",
      questionId: "q1",
      sessionId: "A3-worker",
      hostId: "vega-studio",
    });
    expect(askOf(asked, "C3")).toBeNull();
  });

  test("a remote Worker's question opens its session on the Worker's own Host, not the graph's", () => {
    const asked = paperConstellation(NOW, false, false, {
      openQuestions: [question("A3-a1", "Which base should I use?")],
      workerHosts: { A3: "linux-box" },
    });

    expect(String(asked.constellation.hostId)).toBe("vega-studio");

    const ask = askOf(asked, "A3");

    expect([ask?.sessionId, ask?.hostId]).toEqual(["A3-worker", "linux-box"]);
  });
});

describe("a live question on a Task whose claim is handed to you", () => {
  const live = (id: string, text: string) =>
    new OpenQuestion({
      attemptId: AttemptId.make("B3-a2"),
      question: new ConstellationQuestion({ id, to: "user", text, blocking: true }),
      askedAt: new Date(NOW).toISOString(),
    });

  const inClaim = (id: string, text: string) =>
    new ConstellationQuestion({ id, to: "user", text, blocking: false });

  const partsOf = (s: ReturnType<typeof paperConstellation>) => {
    const row = taskRow(outputView(s, lead, null, NOW), "B3");

    expect(row.handed).not.toBeNull();

    return openedParts(claimOf(s, row), askOf(s, "B3"));
  };

  test("gets its own Answer on the claim's Attempt, and the claim's own copy of it isn't repeated", () => {
    const s = paperConstellation(NOW, false, false, {
      openQuestions: [live("q1", "Keep the old dots?")],
      claimQuestions: { B3: [inClaim("q1", "Keep the old dots?")] },
    });

    const parts = partsOf(s);

    expect(parts.claimQuestion).toBeNull();
    expect([parts.ask?.attemptId, parts.ask?.questionId]).toEqual(["B3-a2", "q1"]);
  });

  test("a later question is answerable while the claim's earlier one stays copy", () => {
    const s = paperConstellation(NOW, false, false, {
      openQuestions: [live("q2", "Ship behind a flag?")],
      claimQuestions: { B3: [inClaim("q1", "Keep the old dots?")] },
    });

    const parts = partsOf(s);

    expect(parts.claimQuestion).toBe("Keep the old dots?");
    expect([parts.ask?.questionId, parts.ask?.text]).toEqual(["q2", "Ship behind a flag?"]);
  });

  test("with no live question, the claim's question is copy and nothing is answerable", () => {
    const s = paperConstellation(NOW, false, false, {
      claimQuestions: { B3: [inClaim("q1", "Keep the old dots?")] },
    });

    expect(partsOf(s)).toEqual({ claimQuestion: "Keep the old dots?", ask: null });
  });
});

describe("a large rail", () => {
  test("224 Tasks index the graph once and aggregate the strip into a bar", () => {
    const big = largeConstellation(224, NOW);
    const before = indexBuilds();
    const view = outputView(big, lead, null, NOW, new Map([["none", false]]));

    taskDetail(big, "T100", lead);
    claimOf(big, taskRow(view, "T100"));
    askOf(big, "T100");
    reveal(big, new Map(), "T100");

    expect(indexBuilds() - before).toBe(1);
    expect(view.rows).toHaveLength(224);
    expect(view.strip.kind).toBe("bar");
    expect(view.strip.kind === "bar" ? view.strip.parts : []).toEqual([
      { tone: "working", share: 1 },
    ]);
  });

  test("a liveness update on 1,000 Tasks reuses the graph and unchanged rows", () => {
    const big = largeConstellation(1000, NOW);
    let reads = 0;

    big.constellation.attempts.forEach((attempt, i, attempts) => {
      Object.defineProperty(attempts, i, {
        get() {
          reads++;

          return attempt;
        },
      });
    });

    const before = indexBuilds();
    const first = outputView(big, lead, null, NOW);

    const liveness = new WorkerLiveness({
      current: new WorkerActivity({
        itemId: "i1",
        turnId: TurnId.make("turn"),
        command: "bun test",
        startedAt: NOW,
      }),
      lastOutputAt: null,
      contextPercent: null,
      queuedInput: 0,
    });

    const next = outputView(withLiveness(big, "T500-a1", { liveness }), lead, null, NOW);

    expect(taskRow(next, "T500").second).toMatchObject({ command: "bun test" });
    expect(reads).toBeLessThanOrEqual(2 * big.projections.length);
    expect(indexBuilds() - before).toBe(1);
    expect(next.rows.filter((r, i) => r !== first.rows[i])).toHaveLength(1);
  });

  test("up to 40 Tasks keep a segment each", () => {
    const strip = stripOf(
      outputView(largeConstellation(40, NOW), lead, null, NOW).rows.flatMap((r) =>
        r.kind === "task" ? [r] : []
      )
    );

    expect(strip.kind === "segments" && strip.segments.length).toBe(40);
  });

  test("an update rebuilds only the rows it changed; the rest keep their objects", () => {
    const first = outputView(source, lead, null, NOW).rows;

    const next = outputView(
      paperConstellation(NOW, false, false, { approved: ["B3-a2"] }),
      lead,
      null,
      NOW
    ).rows;

    const kept = reuseRows(first, next);

    const find = (rows: typeof kept, id: string) =>
      rows.find((r) => r.kind === "task" && r.id === id);

    for (const id of ["A3", "C3", "D3"]) expect(find(kept, id)).toBe(find(first, id));

    expect(find(kept, "B3")).not.toBe(find(first, "B3"));
    expect(find(kept, "B3")).toEqual(find(next, "B3"));
  });
});
