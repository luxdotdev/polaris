import { expect, test } from "bun:test";
import {
  AttemptId,
  Constellation,
  ConstellationResult,
  LogbookEntry,
  LogbookPage,
  Sequence,
  Task,
  TaskId,
} from "@polaris/protocol";
import { Effect, Schema, Struct } from "effect";
import { mixedRecord } from "../../constellation/statusView.testing.ts";
import { B } from "../../engine/constellation.testing.ts";
import { fakeCommands, leadBinding } from "../testing.ts";
import type { ConstellationCommands } from "./shared.ts";
import { constellationTools } from "./index.ts";

const CAP = 16_000;

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));

const call = (commands: ConstellationCommands, name: string, input: Schema.Json) =>
  constellationTools(leadBinding, commands)
    .find((t) => t.name === name)!
    .call(input)
    .then((result) => result.content[0]?.text ?? "");

const statusOf = (summary: string, constellation = mixedRecord().graph): ConstellationCommands => ({
  ...fakeCommands().commands,
  status: () =>
    Effect.succeed(
      new ConstellationResult({
        summary,
        next: "Dispatch.",
        revision: 4,
        sequence: null,
        constellation,
      })
    ),
});

const jsonKeys = (text: string) =>
  Object.keys(
    Schema.decodeUnknownSync(JsonObject)(text.split("\n").find((line) => line.startsWith("{"))!)
  );

const longOutline = Array.from({ length: 900 }, (_, i) => `T${i} · a long Task title · ready`).join(
  "\n"
);

/** The mixed graph, with one Task's brief `chars` long: the graph carries it, `tasks` doesn't. */
const graphWithBrief = (chars: number) => {
  const { graph } = mixedRecord();
  const [first, ...rest] = graph.tasks;

  return Constellation.make(
    Struct.assign(graph, {
      tasks: [Task.make(Struct.assign(first!, { brief: "b".repeat(chars) })), ...rest],
    })
  );
};

test.each([false, true])(
  "status JSON names a leaderless Constellation (ENG-1262, graph: %p)",
  async (graph) => {
    const { graph: constellation } = mixedRecord();

    const commands: ConstellationCommands = {
      ...fakeCommands().commands,
      status: () =>
        Effect.succeed(
          new ConstellationResult({
            summary: "",
            next: "",
            revision: 4,
            sequence: null,
            constellation,
            leaderless: true,
          })
        ),
    };

    expect(await call(commands, "status", { json: true, graph })).toContain('{"leaderless":true,');
  }
);

const GRAPH_KEYS = ["tasks", "constellation", "projections", "proposals"];

test.each([
  ["900 lines", longOutline],
  ["one 15,000-character title", `"Build" · running\nA · "${"t".repeat(15_000)}" · ready`],
])("a requested graph that fits stays whole and the outline is cut: %s", async (_name, outline) => {
  const text = await call(statusOf(outline), "status", { json: true, graph: true });

  expect(text.length).toBeLessThanOrEqual(CAP);
  expect(jsonKeys(text)).toEqual(GRAPH_KEYS);
  expect(text).not.toContain("was left out");
  expect(text).toEndWith("Next: Dispatch.");
});

test("a graph too big for the cap goes first, then outline lines, each said", async () => {
  const commands = statusOf(longOutline, graphWithBrief(CAP));
  const text = await call(commands, "status", { json: true, graph: true });

  expect(text.length).toBeLessThanOrEqual(CAP);
  expect(text).toContain("The graph (constellation, projections) was left out");
  expect(jsonKeys(text)).toEqual(["tasks", "proposals"]);
  expect(text).toMatch(/… \d+ more lines left out .*narrow it with task, openOnly or since/);
  expect(text).toEndWith("Next: Dispatch.");
});

test("status stays under the cap at every outline length, with a graph that fits or not", async () => {
  for (const graph of [mixedRecord().graph, graphWithBrief(CAP)])
    for (let chars = 1; chars < CAP + 200; chars += 13) {
      const outline = "o".repeat(chars);
      const text = await call(statusOf(outline, graph), "status", { json: true, graph: true });

      expect(text.length).toBeLessThanOrEqual(CAP);
    }
});

test("V-377: status { json: true } drops JSON before clipping a Lead-dismissal block", async () => {
  const record = mixedRecord();

  const dismissalRows = Array.from(
    { length: 20 },
    (_, i) =>
      `  V-${i + 1} (Critical, False positive, reopened by the user, now dismissed by the user): "${"a".repeat(240)}"… (cut at 240 characters; vulnerabilities { id: "V-${i + 1}", checkout: "all" } has it whole)`
  );

  const outline = [
    '"Build" · completed · revision 4',
    "Dismissed by the lead, not the user (20):",
    ...dismissalRows,
    ...Array.from({ length: 400 }, (_, i) => `T${i} · task detail ${"b".repeat(40)}`),
  ].join("\n");

  const firstTask = record.graph.tasks[0]!;

  // JSON stays under half of TEXT_CAP (~7,750 chars) while outlineRoom (~8,100) is smaller than the 20-row block (~8,450).
  const bigTasks = Array.from({ length: 29 }, (_, i) =>
    Task.make(
      Struct.assign(firstTask, {
        id: TaskId.make(`X${i}`),
        title: `Task ${i} ${"j".repeat(160)}`,
      })
    )
  );

  const commands: ConstellationCommands = {
    ...fakeCommands().commands,
    status: () =>
      Effect.succeed(
        new ConstellationResult({
          summary: outline,
          next: "Start next.",
          revision: 4,
          sequence: null,
          constellation: Constellation.make(Struct.assign(record.graph, { tasks: bigTasks })),
        })
      ),
  };

  const text = await call(commands, "status", { json: true });

  expect(text.length).toBeLessThanOrEqual(CAP);
  expect(text).toContain("The JSON (");
  expect(text).toContain("Dismissed by the lead, not the user (20):");
  expect(text).toContain(
    "  completion · V-20 (Critical, False positive, reopened by the user, now dismissed by the user):"
  );
});

const entry = (sequence: number, text: string) =>
  LogbookEntry.cases.Note.make({
    id: `${sequence}:${B}:${text.length}`,
    sequence: Sequence.make(sequence),
    taskId: B,
    attemptId: AttemptId.make("b1"),
    attempt: 1,
    at: mixedRecord().graph.updatedAt,
    author: "lead",
    text,
    noteId: `note-${sequence}-${text[0]}`,
  });

test("a long Logbook read stays under the cap, ends on a whole sequence and says where to resume", async () => {
  // Three entries share each sequence; a cut inside one would make `since` skip the rest.
  const entries = Array.from({ length: 40 }, (_, i) =>
    ["x", "y", "z"].map((c) => entry(i + 1, c.repeat(500)))
  ).flat();

  const commands: ConstellationCommands = {
    ...fakeCommands().commands,
    logbook: {
      read: () =>
        Effect.succeed(
          new LogbookPage({
            constellationId: leadBinding.constellationId,
            taskId: null,
            attempts: [],
            entries,
            cursor: Sequence.make(40),
          })
        ),
    },
  };

  const text = await call(commands, "logbook_read", {});
  const shown = text.split("\n").filter((line) => line.startsWith("#"));
  const resume = /pass since: (\d+) to read on/.exec(text)?.[1];

  expect(text.length).toBeLessThanOrEqual(CAP);
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThan(entries.length);
  expect(shown.length % 3).toBe(0);

  const prefix = entries.slice(0, shown.length);
  expect(shown).toEqual(
    prefix.map(({ sequence, text }) => `#${sequence} · Attempt 1 · lead · note: ${text}`)
  );
  expect(resume).toBe(String(prefix.at(-1)?.sequence));
  expect(text).toContain(`${entries.length - shown.length} entries left out`);
});
