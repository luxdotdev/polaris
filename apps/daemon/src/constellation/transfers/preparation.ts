import { Context, Predicate, Effect } from "effect";
import { sessionTrailers } from "../../coAuthors/index.ts";
import { EventStore } from "../../store/EventStore.ts";
import type { ConstellationPreparation, ConstellationRuntimeService } from "../runtime.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationWorktrees, gitOperation, transferError } from "../worktrees.ts";
import { startIntegration, verifiedLeadPath } from "../leadCheckout.ts";
import { leadTarget, type RetargetCaller } from "./retarget.ts";
import { acceptFindings } from "../attempts.ts";
import { receiptBelongsTo, sameCommand, workerClaimChecks } from "../claimDraft.ts";
import { finding, refusal } from "../decision.ts";
import { RelayFacts } from "./outbox.ts";
import { TransferStorage, decodeReceipt } from "./storage.ts";
import {
  CheckReceipt,
  ConstellationOutboxPacket,
  ConstellationTransferError,
} from "@polaris/protocol";
import { waitBriefly } from "../cleanup/background.ts";
import { cleanupCommittedWorktrees } from "./cleanup.ts";
import { Schema } from "effect";

/** L supplies Session/Attempt allocation; W adds local git and authenticated relayed receipt observations. */
export const withWorktreePreparation = Effect.fnUntraced(function* (
  runtime: ConstellationRuntimeService
) {
  const worktrees = yield* ConstellationWorktrees;
  const storage = yield* TransferStorage;
  const hostId = yield* ConstellationOwner;
  const scope = yield* Effect.scope;

  const context = yield* Effect.context<EventStore | ConstellationWorktrees | TransferStorage>();

  const store = Context.get(context, EventStore);

  return {
    ...runtime,
    relayedChecks: (attempt) =>
      relayedChecks(storage, attempt).pipe(
        Effect.mapError((e) =>
          refusal(undefined, [finding(e.code, e.message, e.fix ?? "Retry the verdict.")])
        )
      ),
    afterCommit: (binding, command, envelopes) =>
      runtime.afterCommit(binding, command, envelopes).pipe(
        Effect.andThen(
          waitBriefly(
            cleanupCommittedWorktrees(envelopes, hostId).pipe(
              Effect.provide(context),
              // Best-effort: the commit already stands, so no cleanup failure reaches its caller.
              Effect.catchCause((cause) => Effect.logWarning("Worktree cleanup failed", cause))
            ),
            scope
          )
        )
      ),
    prepare: Effect.fnUntraced(function* (binding, command, model, commandId): Effect.fn.Return<
      ConstellationPreparation,
      import("@polaris/protocol").ConstellationRejected
    > {
      const prepared = yield* runtime.prepare(binding, command, model, commandId);
      const record = model.constellations.get(command.constellationId);

      const target = yield* leadTargeted(prepared, record, model, command, binding);

      if (target !== null) return target;

      if (record === undefined || !("attemptId" in command)) return prepared;
      const attempt = record.graph.attempts.find((a) => a.id === command.attemptId);

      if (attempt === undefined) return prepared;
      const relay = (yield* RelayFacts).packet;
      let probe = prepared.claimProbe;
      const checks = [...prepared.recordedChecks];
      let mergeFindings: ReadonlyArray<import("@polaris/protocol").ConstellationFinding> = [];

      const mapError = (e: import("@polaris/protocol").ConstellationTransferError) =>
        refusal(record, [
          finding(
            e.code,
            e.message,
            e.fix ?? "Fetch the branch, check the working tree, and retry."
          ),
        ]);

      if (Predicate.isTagged(command, "WorkerClaim")) {
        if (attempt.hostId === hostId) {
          checks.push(...(yield* workerClaimChecks(store, attempt, command.claim.receipts)));
          probe = yield* worktrees.probeClaim(attempt).pipe(Effect.mapError(mapError));
        } else if (
          relay !== null &&
          relay.entry.id === commandId &&
          relay.entry.attemptId === attempt.id &&
          relay.entry.workerHostId === attempt.hostId &&
          relay.entry.sessionId === attempt.sessionId
        ) {
          probe = relay.claimProbe;
          checks.push(...relay.recordedChecks);
        } else
          return yield* refusal(record, [
            finding(
              "E-RELAY",
              "A remote Claim requires the worker Host's validated outbox",
              "Relay the durable worker request through the Desktop App."
            ),
          ]);
      }

      if (Predicate.isTagged(command, "Review") && Predicate.isTagged(command.action, "Accept")) {
        // Merge only a head the decider would accept: a stale or amended review merges nothing.
        const findings = acceptFindings(record, command, binding);

        if (findings.length > 0) return yield* refusal(record, findings);

        if (attempt.hostId === hostId)
          yield* workerClaimChecks(store, attempt, addedOfWorker(attempt, command.action.receipts));

        const accepted = yield* acceptedChecks(
          record,
          attempt,
          model,
          command.action.mergedHead,
          worktrees,
          storage,
          store
        ).pipe(Effect.mapError(mapError));

        checks.push(...accepted.checks);
        mergeFindings = accepted.findings;
      }

      return {
        ...prepared,
        claimProbe: probe,
        recordedChecks: checks,
        mergeFindings,
      };
    }) satisfies ConstellationRuntimeService["prepare"],
  } satisfies ConstellationRuntimeService;
});

/** The worker's commands an Accept cites beyond the Claim's own, which were checked as it came. */
const addedOfWorker = (
  attempt: import("@polaris/protocol").Attempt,
  receipts: ReadonlyArray<CheckReceipt>
) => {
  const claimed = (attempt.claim?.receipts ?? []).filter(CheckReceipt.guards.Verified);

  return receipts
    .filter(CheckReceipt.guards.Verified)
    .filter(
      ({ item }) =>
        receiptBelongsTo(item, attempt) && !claimed.some((c) => sameCommand(c.item, item))
    );
};

/** Prepare the Plan's integration target before its first event records the branch. */
const startBranch = Effect.fnUntraced(function* (
  model: import("../../store/model.ts").ReadModel,
  command: Extract<import("@polaris/protocol").ConstellationCommand, { _tag: "Plan" }>
) {
  const start = command.start;

  const cwd =
    start === undefined ? undefined : model.sessions.get(start.leadSessionId)?.session.cwd;

  if (cwd === undefined) return undefined;

  const refuse = (e: ConstellationTransferError) =>
    refusal(undefined, [
      finding(
        e.code,
        e.message,
        e.fix ?? "Check that Polaris can create an integration worktree, then start again."
      ),
    ]);

  const branch = yield* gitOperation(() => startIntegration(cwd, command.constellationId)).pipe(
    Effect.mapError(refuse)
  );

  return branch instanceof ConstellationTransferError ? yield* refuse(branch) : branch;
});

/** What a start or a retarget reads from git about the lead target; null for other commands. */
const leadTargeted = Effect.fnUntraced(function* (
  prepared: ConstellationPreparation,
  record: import("../../store/constellation.ts").ConstellationRecord | undefined,
  model: import("../../store/model.ts").ReadModel,
  command: import("@polaris/protocol").ConstellationCommand,
  binding: import("../../engine/constellation.inputs.ts").ConstellationBinding
) {
  if (Predicate.isTagged(command, "Plan") && command.start !== undefined && record === undefined)
    return { ...prepared, leadBranch: yield* startBranch(model, command) };

  if (record !== undefined && Predicate.isTagged(command, "Retarget"))
    return { ...prepared, leadTarget: yield* retargeted(record, model, command, binding) };

  return null;
});

/** The lead target a retarget names, read from git; refused with git's reason and the way on. */
const retargeted = Effect.fnUntraced(function* (
  record: import("../../store/constellation.ts").ConstellationRecord,
  model: import("../../store/model.ts").ReadModel,
  command: Extract<import("@polaris/protocol").ConstellationCommand, { _tag: "Retarget" }>,
  binding: import("../../engine/constellation.inputs.ts").ConstellationBinding
) {
  const refuse = (e: import("@polaris/protocol").ConstellationTransferError) =>
    refusal(record, [finding(e.code, e.message, e.fix ?? "Check the repository, then retry.")]);

  // The Lead's own checkout, where its session started: the anchor for its repository.
  const started = model.sessions.get(record.graph.leadSessionId)?.session.cwd;

  if (started === undefined)
    return yield* refuse(transferError("E-LEAD", "The Lead checkout is unavailable"));

  const by: RetargetCaller =
    binding.kind === "user" ? { kind: "user" } : { kind: "lead", checkout: started };

  const target = yield* gitOperation(() => leadTarget(record.graph, started, command, by)).pipe(
    Effect.mapError(refuse)
  );

  if (target instanceof ConstellationTransferError) return yield* refuse(target);

  return target;
});

const acceptedChecks = Effect.fnUntraced(function* (
  record: import("../../store/constellation.ts").ConstellationRecord,
  attempt: import("@polaris/protocol").Attempt,
  model: import("../../store/model.ts").ReadModel,
  head: string,
  worktrees: ConstellationWorktrees["Service"],
  storage: TransferStorage["Service"],
  store: EventStore["Service"]
) {
  // Checked at each merge: a recorded checkout may have been swapped since the retarget.
  const leadPath = yield* gitOperation(() =>
    verifiedLeadPath(record.graph, model.sessions.get(record.graph.leadSessionId)?.session.cwd)
  );

  if (leadPath === undefined)
    return yield* transferError("E-LEAD", "The Lead checkout is unavailable");

  if (leadPath instanceof ConstellationTransferError) return yield* leadPath;

  const trailers = yield* sessionTrailers(store, attempt.sessionId, null).pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => [])
  );

  const merged = yield* worktrees.mergeClaim(record.graph, attempt, leadPath, head, trailers);

  return { checks: yield* relayedChecks(storage, attempt), findings: merged.findings };
});

/** What the Attempt's worker Host recorded and relayed, from the outbox receipts stored here. */
const relayedChecks = Effect.fnUntraced(function* (
  storage: TransferStorage["Service"],
  attempt: import("@polaris/protocol").Attempt
) {
  const checks: Array<import("../../engine/constellation.inputs.ts").RecordedCheck> = [];

  for (const stored of yield* storage.receipts) {
    const receipt = decodeReceipt(stored);

    const packet = Schema.decodeUnknownSync(Schema.fromJsonString(ConstellationOutboxPacket))(
      receipt.packet
    );

    if (packet.entry.attemptId === attempt.id && packet.entry.workerHostId === attempt.hostId)
      checks.push(...packet.recordedChecks);
  }

  return checks;
});
