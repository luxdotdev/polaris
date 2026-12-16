import { LinearIssueIdentifier } from "@polaris/feedback";
import { Schema } from "effect";
import { eng, linear } from "./index";

export const signatureLine = (signature: string) => `Crash Signature: ${signature}`;

const Candidate = Schema.Struct({
  identifier: LinearIssueIdentifier,
  title: Schema.String,
  labelIds: Schema.Array(Schema.String),
});

export async function searchIssues(term: string, excludeId: string) {
  const { teamId, labels } = await eng();
  const allowed = [labels.get("Feedback"), labels.get("Crash")].filter((id) => id !== undefined);

  if (!allowed.length) return [];

  const result = await linear(
    `query FeedbackSearch($term: String!, $teamId: String!, $filter: IssueFilter!) {
      searchIssues(term: $term, teamId: $teamId, first: 8, includeComments: false,
        filter: $filter) { nodes { identifier title labelIds } }
    }`,
    {
      term,
      teamId,
      filter: {
        id: { neq: excludeId },
        state: { type: { neq: "duplicate" }, name: { neq: "Duplicate" } },
        labels: { some: { id: { in: allowed } } },
      },
    },
    Schema.Struct({ searchIssues: Schema.Struct({ nodes: Schema.Array(Candidate) }) })
  );

  // Recheck the label boundary before sending any titles to Jev.
  return result.searchIssues.nodes
    .filter((issue) => issue.labelIds.some((id) => allowed.includes(id)))
    .map(({ identifier, title }) => ({ identifier, title }));
}
