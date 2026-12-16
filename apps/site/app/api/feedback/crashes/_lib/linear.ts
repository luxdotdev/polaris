import { LinearIssueIdentifier, type CrashSignature } from "@polaris/feedback";
import { Schema } from "effect";
import { eng, linear } from "../../_lib/linear";
import { signatureLine } from "../../_lib/linear/search";
import type { CrashPriority, TrackedCrashIssue } from "./format";

const StateType = Schema.Literals([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);

const IssueNode = Schema.Struct({
  id: Schema.String,
  identifier: LinearIssueIdentifier,
  description: Schema.NullOr(Schema.String),
  priority: Schema.Number,
  createdAt: Schema.String,
  completedAt: Schema.NullOr(Schema.String),
  canceledAt: Schema.NullOr(Schema.String),
  state: Schema.Struct({
    id: Schema.String,
    name: Schema.String,
    type: StateType,
  }),
  labels: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  }),
  relations: Schema.Struct({
    nodes: Schema.Array(Schema.Struct({ type: Schema.String })),
  }),
  comments: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        body: Schema.String,
        createdAt: Schema.String,
      })
    ),
  }),
});

const SignatureIssues = Schema.Struct({
  issues: Schema.Struct({ nodes: Schema.Array(IssueNode) }),
});

const IssueRef = Schema.Struct({
  id: Schema.String,
  identifier: LinearIssueIdentifier,
});

const CreatedIssue = Schema.Struct({
  issueCreate: Schema.Struct({ success: Schema.Literal(true), issue: IssueRef }),
});

const ExistingIssue = Schema.Struct({
  issues: Schema.Struct({ nodes: Schema.Array(IssueRef) }),
});

const UpdatedIssue = Schema.Struct({
  issueUpdate: Schema.Struct({ success: Schema.Literal(true), issue: IssueRef }),
});

const CommentRef = Schema.Struct({ id: Schema.String });

const CreatedComment = Schema.Struct({
  commentCreate: Schema.Struct({ success: Schema.Literal(true), comment: CommentRef }),
});

const ExistingComment = Schema.Struct({
  comments: Schema.Struct({ nodes: Schema.Array(CommentRef) }),
});

export interface EngMetadata {
  readonly teamId: string;
  readonly stateId: string;
  readonly labels: ReadonlyMap<string, string>;
}

export interface CreateCrashIssueInput {
  readonly id: string;
  readonly teamId: string;
  readonly stateId: string;
  readonly priority: CrashPriority;
  readonly title: string;
  readonly description: string;
  readonly labelIds: ReadonlyArray<string>;
}

export interface ReopenCrashIssueInput {
  readonly id: string;
  readonly stateId: string;
  readonly addedLabelIds?: ReadonlyArray<string>;
  readonly priority?: CrashPriority;
}

export interface CommentCrashIssueInput {
  readonly id: string;
  readonly issueId: string;
  readonly body: string;
}

export interface CrashIssueTracker {
  readonly eng: () => Promise<EngMetadata>;
  readonly findBySignature: (
    signature: CrashSignature
  ) => Promise<ReadonlyArray<TrackedCrashIssue>>;
  readonly create: (
    input: CreateCrashIssueInput
  ) => Promise<{ readonly id: string; readonly identifier: LinearIssueIdentifier }>;
  readonly reopen: (
    input: ReopenCrashIssueInput
  ) => Promise<{ readonly id: string; readonly identifier: LinearIssueIdentifier }>;
  readonly comment: (input: CommentCrashIssueInput) => Promise<{ readonly id: string }>;
}

/** Finds every ENG issue whose first line is the exact `Crash Signature: <hex>` marker. */
export async function findCrashIssues(
  signature: CrashSignature
): Promise<ReadonlyArray<TrackedCrashIssue>> {
  const marker = signatureLine(signature);

  const result = await linear(
    `query CrashSignatureIssues($filter: IssueFilter!) {
    issues(first: 20, filter: $filter) {
      nodes {
        id identifier description priority createdAt completedAt canceledAt
        state { id name type }
        labels { nodes { id name } }
        relations { nodes { type } }
        comments(first: 50) { nodes { id body createdAt } }
      }
    }
  }`,
    {
      filter: {
        team: { key: { eq: "ENG" } },
        description: { startsWith: marker },
      },
    },
    SignatureIssues
  );

  return result.issues.nodes
    .filter((issue) => issue.description?.split(/\r?\n/, 1)[0] === marker)
    .map((issue) => ({
      id: issue.id,
      identifier: issue.identifier,
      description: issue.description,
      priority: issue.priority,
      createdAt: issue.createdAt,
      completedAt: issue.completedAt,
      canceledAt: issue.canceledAt,
      state: issue.state,
      labels: issue.labels.nodes,
      isDuplicate: issue.relations.nodes.some((rel) => rel.type === "duplicate"),
      comments: issue.comments.nodes,
    }));
}

/** Creates an ENG Triage crash issue with retry recovery via its deterministic UUID. */
export async function createCrashIssue(input: CreateCrashIssueInput) {
  try {
    const result = await linear(
      `mutation FileCrashIssue($input: IssueCreateInput!) {
      issueCreate(input: $input) { success issue { id identifier } }
    }`,
      { input: { ...input, labelIds: [...input.labelIds] } },
      CreatedIssue
    );

    return result.issueCreate.issue;
  } catch (error) {
    const existing = await linear(
      `query FiledCrashIssue($id: ID!) {
      issues(filter: { id: { eq: $id }, team: { key: { eq: "ENG" } } }) {
        nodes { id identifier }
      }
    }`,
      { id: input.id },
      ExistingIssue
    );

    const issue = existing.issues.nodes[0];

    if (!issue) throw error;

    return issue;
  }
}

type IssueUpdatePayload = {
  stateId: string;
  addedLabelIds?: Array<string>;
  priority?: CrashPriority;
};

/** Reopens a closed crash issue into ENG Triage and appends the `Regression` label. */
export async function reopenCrashIssue(input: ReopenCrashIssueInput) {
  const payload: IssueUpdatePayload = { stateId: input.stateId };

  if (input.addedLabelIds && input.addedLabelIds.length > 0) {
    payload.addedLabelIds = [...input.addedLabelIds];
  }

  if (input.priority !== undefined) payload.priority = input.priority;

  const result = await linear(
    `mutation ReopenCrashIssue($id: String!, $input: IssueUpdateInput!) {
    issueUpdate(id: $id, input: $input) { success issue { id identifier } }
  }`,
    { id: input.id, input: payload },
    UpdatedIssue
  );

  return result.issueUpdate.issue;
}

/** Posts an idempotent daily crash count comment using a deterministic comment UUID. */
export async function commentOnCrashIssue(input: CommentCrashIssueInput) {
  try {
    const result = await linear(
      `mutation CommentCrashIssue($input: CommentCreateInput!) {
      commentCreate(input: $input) { success comment { id } }
    }`,
      { input: { id: input.id, issueId: input.issueId, body: input.body } },
      CreatedComment
    );

    return result.commentCreate.comment;
  } catch (error) {
    const existing = await linear(
      `query ExistingCrashComment($id: ID!) {
      comments(filter: { id: { eq: $id } }) { nodes { id } }
    }`,
      { id: input.id },
      ExistingComment
    );

    const comment = existing.comments.nodes[0];

    if (!comment) throw error;

    return comment;
  }
}

export const linearCrashTracker = (): CrashIssueTracker => ({
  eng,
  findBySignature: findCrashIssues,
  create: createCrashIssue,
  reopen: reopenCrashIssue,
  comment: commentOnCrashIssue,
});
