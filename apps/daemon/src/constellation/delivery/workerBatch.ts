import type { Attempt, DomainEvent } from "@polaris/protocol";
import { Effect } from "effect";
import { decideSession } from "../../engine/session.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import type { SessionRecord } from "../../store/model.ts";
import { acceptedBlockInput } from "../blocked.ts";
import { GraphDecision, refusal } from "../decision.ts";
import { inputDelivered } from "../journal.delivery.ts";
import { journalContext } from "./journal.ts";
import { pendingInputs, type PendingInput } from "./messages.ts";
import { newTurn, takesDelivery } from "./turns.ts";

const MAX_BATCH_ENTRIES = 32;

const MAX_BATCH_CHARS = 32_000;

/** Keep the input that admits the Turn, then add as much of the pending prefix as fits. */
const workerBatch = (graph: ConstellationRecord, first: PendingInput) => {
  const queued = pendingInputs(graph)
    .filter((i) => i.sessionId === first.sessionId && i.id !== first.id)
    .toSorted((a, b) => (a.revision ?? 0) - (b.revision ?? 0));

  const batch = [first];
  let chars = first.text.length;

  for (const input of queued) {
    chars += input.text.length;

    if (batch.length >= MAX_BATCH_ENTRIES || chars > MAX_BATCH_CHARS) break;
    batch.push(input);
  }

  return batch;
};

const batchPrompt = (inputs: ReadonlyArray<PendingInput>, first: PendingInput) => {
  if (inputs.length === 1) return first.text;
  const ordered = inputs.toSorted((a, b) => (a.revision ?? 0) - (b.revision ?? 0));

  return [
    "Polaris · queued worker inputs. Each input's authority applies only to that input.",
    ...ordered.map((input, index) => `Input ${index + 1} of ${ordered.length}\n${input.text}`),
  ].join("\n\n---\n\n");
};

const recoveredBlock = (graph: ConstellationRecord, record: SessionRecord, blocked?: Attempt) => {
  const proof = blocked === undefined ? undefined : graph.interruptions.get(blocked.id);
  const last = record.turns.at(-1);

  return (
    proof?.eligible === true &&
    record.pending.size === 0 &&
    record.session.state === "needs-you" &&
    last?.id === proof.turnId &&
    last.endedAt === proof.at
  );
};

/** Drained at the actual Turn boundary, not when the first input was queued. */
export const deliverWorkerBatch = (
  graph: ConstellationRecord,
  record: SessionRecord,
  blocked: Attempt | undefined,
  trigger: PendingInput
): Effect.Effect<ReadonlyArray<DomainEvent>, ReturnType<typeof refusal>> => {
  const first = blocked === undefined ? trigger : (acceptedBlockInput(graph, blocked) ?? trigger);
  const inputs = workerBatch(graph, first);
  const turn = newTurn(record.session, batchPrompt(inputs, first), new Date().toISOString());

  if (!takesDelivery(record, turn) && !recoveredBlock(graph, record, blocked))
    return Effect.succeed([]);
  const session = decideSession(record, { type: "turn.send", turn });

  if (session.rejection !== null) return Effect.succeed([]);
  const d = new GraphDecision(graph, journalContext(graph, turn.startedAt));

  // The first receipt admits the blocked Attempt; the rest share the same Turn.
  for (const { id, sessionId } of inputs)
    inputDelivered(d, { type: "inputDelivered", id, sessionId, turnEvents: session.events });

  return d.findings.length === 0
    ? Effect.succeed([...session.events, ...d.events])
    : Effect.fail(refusal(graph, d.findings));
};
