import {
  Attempt,
  Constellation,
  ConstellationFinding,
  ConstellationSettings,
  ConstellationTransferError,
} from "@polaris/protocol";
import { Effect, Schema, Struct } from "effect";
import { AT, CID, HOST, LEAD, WS, draft, report } from "../engine/constellation.testing.ts";
import { mergeClaim } from "./merge.ts";

export const mergeFixture = (head: string) => {
  const attempt = Attempt.make(
    Struct.assign(draft(), { state: "review" as const, claim: report("polaris/A", head) })
  );

  const graph = Constellation.make({
    id: CID,
    hostId: HOST,
    leadSessionId: LEAD,
    workspaceId: WS,
    name: "test",
    state: "running",
    revision: 1,
    settings: ConstellationSettings.make({}),
    tasks: [],
    attempts: [attempt],
    pendingNotifications: [],
    createdAt: AT,
    updatedAt: AT,
  });

  return { attempt, graph };
};

export const mergeResult = (root: string, attempt: Attempt, graph: Constellation, head: string) =>
  Effect.runPromise(
    mergeClaim(graph, attempt, root, head).pipe(
      Effect.match({ onFailure: (error) => ({ error }), onSuccess: (ok) => ({ ok }) })
    )
  );

const MergeResult = Schema.Union([
  Schema.Struct({ error: ConstellationTransferError }),
  Schema.Struct({
    ok: Schema.Struct({
      merged: Schema.Boolean,
      leadHead: Schema.String,
      findings: Schema.Array(ConstellationFinding),
    }),
  }),
]);

const MergeJson = Schema.fromJsonString(MergeResult);

export const decodeMergeResult = Schema.decodeUnknownSync(MergeJson);

if (import.meta.main) {
  const [root, head] = Schema.decodeUnknownSync(Schema.Tuple([Schema.String, Schema.String]))(
    process.argv.slice(2)
  );

  const { attempt, graph } = mergeFixture(head);

  console.log(Schema.encodeSync(MergeJson)(await mergeResult(root, attempt, graph, head)));
}
