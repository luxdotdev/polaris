import type { ConstellationEvent } from "../../../protocol/src/constellation/events.ts";
import type { Turn } from "../../../protocol/src/domain.ts";
import type { DomainEvent } from "../../../protocol/src/events.ts";
import { leadTurnContent } from "../../../../apps/daemon/src/constellation/delivery/watchContent.ts";
import type { ReplayGroup } from "./mapping.ts";

const leadEnd = (g: ReplayGroup, id: string, endedAt: string, reply: boolean, ceiling: boolean) => {
  g.endedLeadTurns.add(id);

  return `LeadTurnEnded({ id: ${g.turns.id(id)}, at: ${Date.parse(endedAt)}, reply: ${reply}, ceiling: ${ceiling} })`;
};

export const checkedProse = (
  g: ReplayGroup,
  ends: Extract<ConstellationEvent, { _tag: "LeadProseChecked" }>["ends"]
) => {
  const events: Array<string> = [];

  for (const { turnId, endedAt, readableWithoutPreview } of ends) {
    const candidate = g.proseCandidates.get(turnId);

    if (candidate?.endedAt !== endedAt) continue;
    g.proseCandidates.delete(turnId);
    events.push(`LeadProseChecked(${g.turns.id(turnId)})`);

    if (readableWithoutPreview && candidate.ifReadable !== null && !g.endedLeadTurns.has(turnId)) {
      events.push(leadEnd(g, turnId, endedAt, false, candidate.ifReadable === "ceiling"));
      g.lateLeadEnds.delete(turnId);
    }
  }

  return events;
};

export const promoteLateEnds = (
  g: ReplayGroup,
  {
    id,
    sessionId,
    turnId,
  }: Pick<
    Extract<ConstellationEvent, { _tag: "WorkerInputDelivered" }>,
    "id" | "sessionId" | "turnId"
  >
) => {
  const promoted: string[] = [];

  for (const [candidateId, candidate] of g.lateLeadEnds) {
    if (candidate.sessionId === sessionId && candidate.inputs.has(id) && candidateId === turnId) {
      promoted.push(leadEnd(g, candidateId, candidate.endedAt, true, false));
      g.lateLeadEnds.delete(candidateId);
    } else if (![...candidate.inputs].some((input) => g.inFlightLeadInputs.has(input)))
      g.lateLeadEnds.delete(candidateId);
  }

  return promoted;
};

/** A Lead Turn joins the digest. */
export const mapLeadTurnEnd = (
  g: ReplayGroup,
  event: typeof DomainEvent.cases.TurnEnded.Type,
  host: string
): Array<string> => {
  const { turn } = event;

  if (g.navigator === null || g.lead !== turn.sessionId || turn.endedAt === null) return [];

  if (host !== g.owner)
    throw new Error("A Lead Turn was not committed by the Constellation's owner");

  const reply =
    g.replyStarts.has(JSON.stringify([turn.sessionId, turn.startedAt])) ||
    g.replyTurns.has(JSON.stringify([turn.sessionId, turn.id]));

  const kickoff = g.kickoff?.turnId === turn.id ? g.kickoff : null;

  const { routine, ifReadable } = leadTurnContent(
    event,
    g.newsRevision > g.coveredNewsRevision,
    kickoff?.ownAction
  );

  if (kickoff !== null) g.kickoff = null;

  const candidate = event.replyWithoutPreview === true && !g.filedLeadQuestions.has(turn.id);
  const events = candidate ? [g.event(host, `LeadProseCandidate(${g.turns.id(turn.id)})`)] : [];

  if (candidate) g.proseCandidates.set(turn.id, { endedAt: turn.endedAt, ifReadable });

  if (routine !== "empty" || reply)
    return [
      ...events,
      g.event(host, leadEnd(g, turn.id, turn.endedAt, reply, routine === "ceiling")),
    ];

  if (g.inFlightLeadInputs.size > 0)
    g.lateLeadEnds.set(turn.id, {
      sessionId: turn.sessionId,
      endedAt: turn.endedAt,
      inputs: new Set(g.inFlightLeadInputs),
    });

  return events;
};

/** A resumed Lead Turn reuses its ID, so the previous end stops being pending. */
export const mapLeadTurnStart = (g: ReplayGroup, turn: Turn, host: string): Array<string> => {
  if (g.navigator === null || g.lead !== turn.sessionId) return [];
  g.lateLeadEnds.delete(turn.id);
  const ended = g.endedLeadTurns.delete(turn.id);
  const candidate = g.proseCandidates.delete(turn.id);

  if (!ended && !candidate) return [];

  if (host !== g.owner)
    throw new Error("A Lead Turn was not committed by the Constellation's owner");

  return [g.event(host, `LeadTurnReopened(${g.turns.id(turn.id)})`)];
};
