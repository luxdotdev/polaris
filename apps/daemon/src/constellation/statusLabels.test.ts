import { expect, test } from "bun:test";
import {
  Constellation,
  ConstellationEvent,
  EventEnvelope,
  ExitCondition,
  LoopReading,
  NotificationItem,
  Sequence,
  SessionId,
  Task,
  type TaskId,
  TaskSweep,
} from "@polaris/protocol";
import { Effect } from "effect";
import { A, AT, B, CID, LEAD, planned, task } from "../engine/constellation.testing.ts";
import { foldConstellation, type ConstellationRecord } from "../store/constellation.ts";
import { graphData, taskData } from "./data.ts";
import { digestName, withholdTransfer } from "./delivery/privateResults.ts";
import { watchPrompt } from "./delivery/watch.ts";
import { loopNotificationLine } from "./loop/format.ts";
import { loopNotificationSources } from "./taskSources.ts";
import { graphResult } from "./service.ts";
import { statusOutline, statusSince } from "./status.ts";
import { projectStatus, type WorkerText } from "./statusPrivacy.ts";

const E = ConstellationEvent.cases;

const SUCCESSOR = SessionId.make("successor");

const NAME = "Fixture name";

const GROUP = "Fixture group";

const COMMAND = "fixture-command --strict";

const OUTPUT = "fixture-command found 3 errors";

const REASON = "Fixture hand-up reason";

const only =
  (reader: SessionId): WorkerText =>
  (source, hasText) =>
    !hasText || source === reader;

const looped = (command: string, revision: number) =>
  new Task({
    ...taskData(task(A)),
    group: GROUP,
    loop: { until: ExitCondition.cases.Command.make({ command }), cap: 1 },
    revision,
    canceled: false,
  });

const fold = (record: ConstellationRecord, events: ReadonlyArray<ConstellationEvent>) =>
  events.reduce((current, event) => foldConstellation(current, event, AT)!, record);

const named = () =>
  foldConstellation(
    undefined,
    E.ConstellationStarted.make({
      constellationId: CID,
      revision: 0,
      constellation: new Constellation({ ...graphData(planned([]).graph), name: NAME }),
    }),
    AT
  )!;

const round = { constellationId: CID, taskId: A, round: 1, at: AT };

const checked = E.LoopChecked.make({
  ...round,
  revision: 2,
  reading: LoopReading.cases.Command.make({ command: COMMAND, exitCode: 1, summary: OUTPUT }),
  met: false,
  after: A,
  basis: { attempts: [], head: null },
  runId: null,
});

/** The first Lead declares and stops the Loop, hands it up, then is replaced. */
const events = (by: "lead" | "user") => [
  E.TaskDeclared.make({ constellationId: CID, revision: 1, by, task: looped(COMMAND, 0) }),
  checked,
  E.LoopStopped.make({ ...round, revision: 3, cause: "cap" }),
  E.LoopHandedUp.make({ ...round, revision: 4, reason: REASON }),
  E.LeadChanged.make({ constellationId: CID, revision: 5, from: LEAD, to: SUCCESSOR, summary: "" }),
];

const views = (record: ConstellationRecord, by: "lead" | "user", reader: SessionId) => {
  const workerText = only(reader);

  const envelopes = events(by).map(
    (event, i) =>
      new EventEnvelope({
        event,
        sequence: Sequence.make(i + 1),
        occurredAt: AT,
        commandId: null,
      })
  );

  return {
    outline: statusOutline(record, undefined, undefined, { workerText }),
    since: statusSince(record, envelopes, 0, undefined, undefined, { workerText }),
    json: JSON.stringify(
      projectStatus(
        graphResult(record, null, true, undefined, undefined, undefined, { workerText }),
        record,
        workerText
      )
    ),
    watch: watchPrompt(record, {
      leadTurns: 0,
      lastMessage: "",
      status: "",
      steered: false,
      workerText,
    }),
  };
};

test("a name, a group and a Loop's prose stay with the Lead that wrote them (ENG-1324)", () => {
  const record = fold(named(), events("lead"));
  const own = views(record, "lead", LEAD);
  const other = views(record, "lead", SUCCESSOR);

  for (const text of [NAME, GROUP, COMMAND, REASON, OUTPUT]) {
    expect(own.outline).toContain(text);
    expect(own.json).toContain(text);

    for (const view of Object.values(other)) expect(view).not.toContain(text);
  }

  expect(own.watch).toContain(NAME);
  expect(own.since).toContain(OUTPUT);

  // What the graph needs to move on is still there.
  expect(other.outline).toContain(`Constellation ${CID}`);
  expect(other.outline).toContain("Group: Private Worker text withheld.");
  expect(other.outline).toContain(
    "Loop · round 1 of 1 · until its command passes · cap reached · stopped after round 1"
  );
  expect(other.outline).toContain("Round 1 read: exit 1");
  expect(other.outline).toContain("Handed up to the user: Private Worker text withheld.");
  expect(other.since).toContain("A: round 1 checked · exit 1.");
  expect(other.watch).toContain(`Constellation ${CID}`);
});

test("a review Task's Sweep scopes stay with the Lead that wrote them, in status JSON too (ENG-1779)", () => {
  const scopes = ["Fixture whole scope", "Fixture pair scope", "Fixture worker scope"] as const;
  const runner = { harness: "codex", model: "gpt-6.1-sol" } as const;

  const swept = (id: TaskId, sweep: TaskSweep, revision: number) =>
    E.TaskDeclared.make({
      constellationId: CID,
      revision,
      by: "lead",
      task: new Task({ ...taskData(task(id)), sweep, revision: 0, canceled: false }),
    });

  const record = fold(named(), [
    swept(
      A,
      TaskSweep.cases.Paired.make({
        scope: scopes[0],
        pairs: [{ ...runner, scope: scopes[1] }, runner],
      }),
      1
    ),
    swept(B, TaskSweep.cases.Pair.make({ ...runner, of: A, scope: scopes[2], effort: null }), 2),
  ]);

  for (const scope of scopes) {
    expect(views(record, "lead", LEAD).json).toContain(scope);
    expect(views(record, "lead", SUCCESSOR).json).not.toContain(scope);
  }
});

test("a user's group and Loop command are shown to every reader", () => {
  const { outline } = views(fold(named(), events("user")), "user", SUCCESSOR);

  expect(outline).toContain(GROUP);
  expect(outline).toContain(COMMAND);
  expect(outline).toContain(OUTPUT);
  expect(outline).not.toContain(REASON);
});

test("a reading keeps its command's author after another Lead edits the command", () => {
  const record = fold(named(), [
    ...events("lead"),
    E.TaskEdited.make({
      constellationId: CID,
      revision: 6,
      by: "lead",
      task: looped("second-command", 1),
    }),
  ]);

  const first = views(record, "lead", LEAD).outline;
  const second = views(record, "lead", SUCCESSOR).outline;

  expect(first).toContain(OUTPUT);
  expect(first).not.toContain("second-command");
  expect(second).toContain("second-command");
  expect(second).not.toContain(OUTPUT);
});

test("the Navigator that started a Constellation is the author of its name", () => {
  const navigator = SessionId.make("navigator");

  const record = fold(named(), [
    E.NavigatorAttached.make({ constellationId: CID, revision: 1, sessionId: navigator }),
  ]);

  expect(views(record, "lead", navigator).outline).toContain(NAME);
  expect(views(record, "lead", LEAD).outline).not.toContain(NAME);
});

test("a Lead update on a Loop names its command's author and still says what happened", () => {
  const record = fold(named(), events("lead"));

  const item = NotificationItem.cases.Loop.make({ taskId: A, round: 1, outcome: "exited" });

  expect(loopNotificationSources(record, item)).toEqual([LEAD]);
  expect(loopNotificationLine(record, item)).toContain(OUTPUT);
  expect(loopNotificationLine(record, item, only(SUCCESSOR))).toBe(
    "A: exit condition met after round 1 (until its command passes). Round 1 read: exit 1. The Loop is done."
  );
});

test("a new Lead's update opens with the name only when its author's text may reach it", async () => {
  const record = fold(named(), events("lead"));

  const name = (admit: boolean) =>
    Effect.runPromise(digestName(record, admit ? () => Effect.succeed(true) : withholdTransfer));

  expect(await name(true)).toBe(NAME);
  expect(await name(false)).toBe(`Constellation ${CID}`);
});
