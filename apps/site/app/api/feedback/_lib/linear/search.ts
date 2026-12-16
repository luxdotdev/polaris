import { LinearIssueIdentifier } from "@polaris/feedback";
import { Schema } from "effect";
import { eng, linear } from "./index";

export const signatureLine = (signature: string) => `Crash Signature: ${signature}`;

const Candidate = Schema.Struct({ identifier: LinearIssueIdentifier, title: Schema.String });

const Matches = Schema.Struct({
  issues: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        identifier: LinearIssueIdentifier,
        description: Schema.NullOr(Schema.String),
      })
    ),
  }),
});

// Keep the marker on the first line, outside all untrusted prose and quoted Feedback.
export async function bySignature(signature: string, excludeId: string) {
  const marker = signatureLine(signature);

  const result = await linear(
    `query FeedbackCrash($filter: IssueFilter!) {
    issues(first: 10, filter: $filter) { nodes { identifier description } }
  }`,
    {
      filter: {
        team: { key: { eq: "ENG" } },
        id: { neq: excludeId },
        description: { startsWith: marker },
        or: [
          { state: { type: { in: ["triage", "backlog", "unstarted", "started"] } } },
          { completedAt: { gte: "-P30D" } },
          { canceledAt: { gte: "-P30D" }, state: { type: { eq: "canceled" } } },
        ],
      },
    },
    Matches
  );

  return result.issues.nodes.find((issue) => issue.description?.split(/\r?\n/, 1)[0] === marker)
    ?.identifier;
}

export async function searchIssues(term: string, excludeId: string) {
  const { teamId } = await eng();

  const result = await linear(
    `query FeedbackSearch($term: String!, $teamId: String!, $exclude: ID!) {
    searchIssues(term: $term, teamId: $teamId, first: 8, includeComments: false,
      filter: {id: {neq: $exclude}, state: {type: {neq: "duplicate"}}}) { nodes { identifier title } }
  }`,
    { term, teamId, exclude: excludeId },
    Schema.Struct({ searchIssues: Schema.Struct({ nodes: Schema.Array(Candidate) }) })
  );

  return result.searchIssues.nodes;
}
