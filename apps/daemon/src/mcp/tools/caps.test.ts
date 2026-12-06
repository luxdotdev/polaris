import { expect, test } from "bun:test";
import {
  AttemptId,
  ConstellationResult,
  LogbookEntry,
  LogbookPage,
  Sequence,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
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

test("a long status stays under 16,000 characters: the graph goes first, then outline lines, each said", async () => {
  const record = mixedRecord();

  const outline = Array.from({ length: 900 }, (_, i) => `T${i} · a long Task title · ready`).join(
    "\n"
  );

  const commands: ConstellationCommands = {
    ...fakeCommands().commands,
    status: () =>
      Effect.succeed(
        new ConstellationResult({
          summary: outline,
          next: "Dispatch.",
          revision: 4,
          sequence: null,
          constellation: record.graph,
        })
      ),
  };

  const text = await call(commands, "status", { json: true, graph: true });
  const json = text.split("\n").find((line) => line.startsWith("{"))!;

  expect(text.length).toBeLessThanOrEqual(CAP);
  expect(text).toContain("The graph (constellation, projections) was left out");
  expect(Object.keys(Schema.decodeUnknownSync(JsonObject)(json))).toEqual(["tasks", "proposals"]);
  expect(text).toMatch(/… \d+ more lines left out .*narrow it with task, openOnly or since/);
  expect(text).toEndWith("Next: Dispatch.");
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
  expect(shown.length % 3).toBe(0);
  expect(resume).toBe(String(shown.length / 3));
  expect(text).toContain(`${entries.length - shown.length} entries left out`);
});
