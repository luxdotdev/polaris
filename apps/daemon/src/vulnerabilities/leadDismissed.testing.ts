/** A Workspace's log in which its Constellation's Lead dismissed records, for completion tests. */
import {
  type ConstellationId,
  DomainEvent,
  LeadActor,
  type SessionId,
  type Severity,
  type WorkspaceId,
} from "@polaris/protocol";
import { Schema } from "effect";
import { VulnerabilityCaller, VulnerabilityCommand } from "./commands.ts";
import { draft, OPUS, Scenario, v, WORKSPACE } from "./decider.testing.ts";

const Log = Schema.Array(DomainEvent);

const encode = Schema.encodeSync(Schema.fromJsonString(Log));

const decode = Schema.decodeSync(Schema.fromJsonString(Log));

/**
 * One record per note, each found by a worker's Sweep and dismissed by `lead` as the Lead of
 * `constellationId`, in order (`severities[i]`, else High); the events as committed in `workspaceId`.
 */
export const leadDismissedLog = (
  workspaceId: WorkspaceId,
  constellationId: ConstellationId,
  lead: SessionId,
  notes: ReadonlyArray<string>,
  severities: ReadonlyArray<Severity> = []
) => {
  const s = new Scenario();

  s.start(OPUS);
  notes.forEach((_, index) =>
    s.record(OPUS, draft(`Flaw ${index + 1}`, severities[index] ?? "high", `src/f${index}.ts`))
  );
  s.finish(OPUS);

  const seat = {
    lead: new LeadActor({ constellationId, sessionId: lead, harness: "claude", model: null }),
    sweeps: new Set(s.book.sweeps.keys()),
  };

  notes.forEach((note, index) => {
    const refused = s.send(
      VulnerabilityCaller.Lead({ seats: [seat] }),
      VulnerabilityCommand.Dismiss({
        vulnerabilityId: v(index + 1),
        reason: "false-positive",
        note,
      })
    );

    if (refused !== null) throw new Error(`The Lead's dismissal was refused: ${refused}`);
  });

  return decode(encode(s.log).replaceAll(`"${WORKSPACE}"`, JSON.stringify(workspaceId)));
};
