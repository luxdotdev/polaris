import { expect, test } from "bun:test";
import { Schema } from "effect";
import { TurnId } from "../ids.ts";
import { AttemptId, TaskId, TaskProjection } from "./domain.ts";
import { WorkerActivity, WorkerLiveness } from "./liveness.ts";

const liveness = new WorkerLiveness({
  current: new WorkerActivity({
    itemId: "tool:1",
    turnId: TurnId.make("turn:1"),
    command: "bun run test",
    startedAt: 1_759_360_000_000,
  }),
  lastOutputAt: 1_759_360_001_000,
  contextPercent: 85,
  queuedInput: 2,
});

const projection = new TaskProjection({
  taskId: TaskId.make("A1"),
  state: "working",
  latestAttemptId: AttemptId.make("attempt:1"),
  blockedBy: [],
  gatePromoted: false,
  stale: false,
  branchFetched: true,
  liveness,
});

test("a projection always carries liveness: null when nothing was observed", () => {
  const { liveness: _liveness, ...rest } = Schema.encodeSync(TaskProjection)(projection);

  expect(() => Schema.decodeUnknownSync(TaskProjection)(rest)).toThrow();
  expect(Schema.decodeUnknownSync(TaskProjection)({ ...rest, liveness: null }).liveness).toBeNull();
});

test("unknown context/output remain null and invalid observed counters are rejected", () => {
  const unknown = { current: null, lastOutputAt: null, contextPercent: null, queuedInput: 0 };
  const decode = Schema.decodeUnknownSync(WorkerLiveness);

  expect(decode(unknown)).toEqual(unknown);
  expect(() => decode({ ...unknown, queuedInput: -1 })).toThrow();
  expect(() => decode({ ...unknown, contextPercent: 101 })).toThrow();
  expect(() => decode({ ...unknown, lastOutputAt: -1 })).toThrow();
});

test("activeTurn is absent from an older Daemon and decodes as unknown", () => {
  const encoded = Schema.encodeSync(WorkerLiveness)(liveness);
  expect("activeTurn" in encoded).toBe(false);
  expect(Schema.decodeUnknownSync(WorkerLiveness)(encoded).activeTurn).toBeUndefined();
  expect(
    Schema.decodeUnknownSync(WorkerLiveness)({ ...encoded, activeTurn: false }).activeTurn
  ).toBe(false);
});
