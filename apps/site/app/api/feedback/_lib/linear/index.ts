import { EngAreaLabel, LinearIssueIdentifier } from "@polaris/feedback";
import { Schema } from "effect";
import { linear } from "./client";

export { linear };

const Named = Schema.Struct({ id: Schema.String, name: Schema.String });

const Metadata = Schema.Struct({
  teams: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        states: Schema.Struct({ nodes: Schema.Array(Named) }),
      })
    ),
  }),
  issueLabels: Schema.Struct({
    nodes: Schema.Array(Named),
    pageInfo: Schema.Struct({
      hasNextPage: Schema.Boolean,
      endCursor: Schema.NullOr(Schema.String),
    }),
  }),
});

async function loadEng() {
  const labels = new Map<string, string>();
  let after: string | null = null;

  while (true) {
    const page: typeof Metadata.Type = await linear(
      `query FeedbackMetadata($after: String) {
      teams(filter: {key: {eq: "ENG"}}) { nodes {
        id states(filter: {type: {eq: "triage"}}) { nodes { id name } }
      } }
      issueLabels(first: 100, after: $after, filter: {isGroup: {eq: false},
        or: [{team: {key: {eq: "ENG"}}}, {team: {null: true}}]}) {
        nodes { id name } pageInfo { hasNextPage endCursor }
      }
    }`,
      { after },
      Metadata
    );

    const team = page.teams.nodes[0];
    const state = team?.states.nodes[0];

    if (!team || !state) throw new Error("ENG Triage not configured");

    for (const label of page.issueLabels.nodes) {
      if (Schema.is(EngAreaLabel)(label.name)) labels.set(label.name, label.id);
    }

    const info = page.issueLabels.pageInfo;

    if (!info.hasNextPage) return { teamId: team.id, stateId: state.id, labels };

    if (!info.endCursor || info.endCursor === after) throw new Error("Invalid ENG label page");
    after = info.endCursor;
  }
}

let metadata: { expires: number; value: ReturnType<typeof loadEng> } | undefined;

export function eng() {
  if (!metadata || metadata.expires <= Date.now()) {
    const value = loadEng().catch((error) => {
      if (metadata?.value === value) metadata = undefined;
      throw error;
    });

    metadata = { expires: Date.now() + 300_000, value };
  }

  return metadata.value;
}

const Issue = Schema.Struct({
  identifier: LinearIssueIdentifier,
  url: Schema.String,
  createdAt: Schema.String,
});

const Created = Schema.Struct({
  issueCreate: Schema.Struct({ success: Schema.Literal(true), issue: Issue }),
});

const Existing = Schema.Struct({ issues: Schema.Struct({ nodes: Schema.Array(Issue) }) });

export async function createIssue(input: {
  id: string;
  teamId: string;
  stateId: string;
  title: string;
  description: string;
  labelIds: string[];
}) {
  try {
    const result = await linear(
      `mutation FileFeedback($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { identifier url createdAt } }
    }`,
      { input },
      Created
    );

    return result.issueCreate.issue;
  } catch (error) {
    // A Workflow retry may follow a lost create response or an interrupted duplicate relation.
    const result = await linear(
      `query FiledFeedback($id: ID!) {
      issues(filter: {id: {eq: $id}, team: {key: {eq: "ENG"}}}) { nodes { identifier url createdAt } }
    }`,
      { id: input.id },
      Existing
    );

    const issue = result.issues.nodes[0];

    if (!issue) throw error;

    return issue;
  }
}

export async function markDuplicate(issueId: string, relatedIssueId: string) {
  await linear(
    `mutation DuplicateFeedback($input: IssueRelationCreateInput!) {
    issueRelationCreate(input: $input) { success }
  }`,
    { input: { issueId, relatedIssueId, type: "duplicate" } },
    Schema.Struct({ issueRelationCreate: Schema.Struct({ success: Schema.Literal(true) }) })
  );
}
