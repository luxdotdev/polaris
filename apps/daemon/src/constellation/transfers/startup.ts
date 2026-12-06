import {
  ConstellationCommand,
  ConstellationOutboxEntry,
  ConstellationOutboxPacket,
  type Attempt,
  type Constellation,
} from "@polaris/protocol";
import { Effect, Predicate, Stream, SubscriptionRef } from "effect";
import type { ReadModel } from "../../store/model.ts";
import { finding, refusal } from "../decision.ts";
import { fxWorkerModeFinding } from "../permissionCeiling.ts";
import { TransferStorage } from "./storage.ts";

/** Called in the owner's commit so a Lead mode change and admission have one order. */
export const decideRemoteStartup = (graph: Constellation, attempt: Attempt, model: ReadModel) => {
  const record = model.constellations.get(graph.id);
  const current = record?.graph;

  const lead =
    current === undefined ? undefined : model.sessions.get(current.leadSessionId)?.session;

  const active = current?.attempts.findLast((a) => a.taskId === attempt.taskId);

  if (
    current === undefined ||
    current.state === "archived" ||
    current.state === "completed" ||
    active?.id !== attempt.id ||
    active.state !== "working" ||
    record?.stale.has(attempt.id) === true ||
    lead === undefined ||
    lead.state === "archived"
  )
    return Effect.fail(
      refusal(record, [
        finding(
          "E-STARTUP",
          "Worker startup is no longer eligible",
          "Read the current Task status."
        ),
      ])
    );

  const unsupported = fxWorkerModeFinding(active.workerHarness, lead.permissionMode);

  return unsupported === null ? Effect.succeed([]) : Effect.fail(refusal(record, [unsupported]));
};

/** After acquiring a slot, wait for a fresh owner decision over the existing Client relay. */
export const requestRemoteStartup = Effect.fnUntraced(function* (
  graph: Constellation,
  attempt: Attempt
) {
  const storage = yield* TransferStorage;
  const id = `${attempt.hostId}:${attempt.id}:startup:${crypto.randomUUID()}`;

  const entry = ConstellationOutboxEntry.make({
    id,
    constellationId: graph.id,
    ownerHostId: graph.hostId,
    workerHostId: attempt.hostId,
    sessionId: attempt.sessionId,
    attemptId: attempt.id,
    command: ConstellationCommand.cases.WorkerStartup.make({
      constellationId: graph.id,
      attemptId: attempt.id,
    }),
  });

  yield* storage.enqueue(
    ConstellationOutboxPacket.make({ entry, claimProbe: null, recordedChecks: [] })
  );

  const receipts = yield* SubscriptionRef.changes(storage.changes).pipe(
    Stream.mapEffect(() => storage.existing(id)),
    Stream.map((stored) => stored?.receipt),
    Stream.filter((receipt) => receipt != null),
    Stream.take(1),
    Stream.runCollect
  );

  const receipt = receipts[0]!;

  if (Predicate.isTagged(receipt, "Refused")) return yield* receipt.rejection;
});
