import { CrashSignature, LinearIssueIdentifier } from "@polaris/feedback";
import { Schema } from "effect";
import { eng, linear } from "../../_lib/linear";
import { canonicalIssue } from "../../_lib/linear/canonical";
import { signatureLine } from "../../_lib/linear/search";
import type { TrackedSignature } from "./axiom";
import { crashIssueUuid, type CrashPriority, type TrackedCrashIssue } from "./format";

const StateType = Schema.Literals([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);

const PageInfo = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});

const CommentNode = Schema.Struct({
  id: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
});

const CommentConnection = Schema.Struct({
  nodes: Schema.Array(CommentNode),
  pageInfo: PageInfo,
});

const IssueDetails = Schema.Struct({
  issue: Schema.NullOr(
    Schema.Struct({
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
      comments: CommentConnection,
    })
  ),
});

const IssueCommentsPage = Schema.Struct({
  issue: Schema.NullOr(Schema.Struct({ comments: CommentConnection })),
});

const TrackedPage = Schema.Struct({
  issues: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        description: Schema.NullOr(Schema.String),
        state: Schema.Struct({ name: Schema.String, type: Schema.String }),
      })
    ),
    pageInfo: PageInfo,
  }),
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

const UpdatedComment = Schema.Struct({
  commentUpdate: Schema.Struct({ success: Schema.Literal(true), comment: CommentRef }),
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

export interface UpdateCrashCommentInput {
  readonly id: string;
  readonly body: string;
}

export interface CrashIssueTracker {
  readonly eng: () => Promise<EngMetadata>;
  /** Every signature with a cron-owned issue, so none depends on its rank to be reconciled. */
  readonly signatures: () => Promise<ReadonlyArray<TrackedSignature>>;
  readonly findCanonical: (signature: CrashSignature) => Promise<TrackedCrashIssue | null>;
  readonly create: (
    input: CreateCrashIssueInput
  ) => Promise<{ readonly id: string; readonly identifier: LinearIssueIdentifier }>;
  readonly reopen: (
    input: ReopenCrashIssueInput
  ) => Promise<{ readonly id: string; readonly identifier: LinearIssueIdentifier }>;
  readonly comment: (input: CommentCrashIssueInput) => Promise<{ readonly id: string }>;
  readonly updateComment: (input: UpdateCrashCommentInput) => Promise<{ readonly id: string }>;
}

function nextCursor(info: typeof PageInfo.Type, seen: Set<string>): string | null {
  if (!info.hasNextPage) return null;
  const cursor = info.endCursor;

  if (!cursor || seen.has(cursor)) throw new Error("Invalid Linear crash comment page");
  seen.add(cursor);

  return cursor;
}

async function fetchRemainingComments(
  issueId: string,
  initial: typeof CommentConnection.Type
): Promise<ReadonlyArray<typeof CommentNode.Type>> {
  const comments: Array<typeof CommentNode.Type> = [...initial.nodes];
  const seen = new Set<string>();
  let after = nextCursor(initial.pageInfo, seen);

  while (after) {
    const page = await linear(
      `query CrashIssueComments($id: String!, $after: String!) {
      issue(id: $id) {
        comments(first: 50, after: $after) {
          nodes { id body createdAt }
          pageInfo { hasNextPage endCursor }
        }
      }
    }`,
      { id: issueId, after },
      IssueCommentsPage
    );

    const connection = page.issue?.comments;

    if (!connection) break;
    comments.push(...connection.nodes);
    after = nextCursor(connection.pageInfo, seen);
  }

  return comments;
}

const signatureOf = (description: string | null) => {
  const line = description?.split(/\r?\n/, 1)[0] ?? "";
  const signature = line.slice(signatureLine("").length);

  return line.startsWith(signatureLine("")) && Schema.is(CrashSignature)(signature)
    ? signature
    : null;
};

/** Lists the signatures of cron-owned issues; a marker on any other issue is ignored (V-446). */
export async function trackedSignatures(): Promise<ReadonlyArray<TrackedSignature>> {
  const tracked: Array<TrackedSignature> = [];
  const seen = new Set<string>();
  let after: string | null = null;

  do {
    const page: typeof TrackedPage.Type = await linear(
      `query TrackedCrashSignatures($filter: IssueFilter!, $after: String) {
      issues(first: 100, after: $after, filter: $filter) {
        nodes { id description state { name type } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
      {
        filter: {
          team: { key: { eq: "ENG" } },
          description: { startsWith: signatureLine("") },
        },
        after,
      },
      TrackedPage
    );

    for (const { id, description, state } of page.issues.nodes) {
      const signature = signatureOf(description);

      if (signature === null || id !== crashIssueUuid(signature)) continue;

      // A duplicate's state can be typed canceled too, but its root may still be open.
      const canceled = state.type === "canceled" && state.name.toLowerCase() !== "duplicate";
      tracked.push({ signature, canceled });
    }

    after = nextCursor(page.issues.pageInfo, seen);
  } while (after);

  return tracked;
}

/** Resolves the canonical ENG issue via shared `canonicalIssue` and loads cron details + comments. */
export async function findCanonicalCrashIssue(
  signature: CrashSignature
): Promise<TrackedCrashIssue | null> {
  const canonical = await canonicalIssue(signature);

  if (!canonical) return null;

  const result = await linear(
    `query CrashIssueDetails($id: String!) {
    issue(id: $id) {
      id identifier description priority createdAt completedAt canceledAt
      state { id name type }
      labels { nodes { id name } }
      comments(first: 50) {
        nodes { id body createdAt }
        pageInfo { hasNextPage endCursor }
      }
    }
  }`,
    { id: canonical.id },
    IssueDetails
  );

  const issue = result.issue;

  if (!issue) return null;
  const comments = await fetchRemainingComments(issue.id, issue.comments);

  return {
    id: issue.id,
    identifier: issue.identifier,
    description: issue.description,
    priority: issue.priority,
    createdAt: issue.createdAt,
    completedAt: issue.completedAt,
    canceledAt: issue.canceledAt,
    state: issue.state,
    labels: issue.labels.nodes,
    comments,
  };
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

/** Updates an existing daily crash count comment in place when late arrivals arrive for that day. */
export async function updateCrashComment(input: UpdateCrashCommentInput) {
  const result = await linear(
    `mutation UpdateCrashComment($id: String!, $input: CommentUpdateInput!) {
    commentUpdate(id: $id, input: $input) { success comment { id } }
  }`,
    { id: input.id, input: { body: input.body } },
    UpdatedComment
  );

  return result.commentUpdate.comment;
}

export const linearCrashTracker = (): CrashIssueTracker => ({
  eng,
  signatures: trackedSignatures,
  findCanonical: findCanonicalCrashIssue,
  create: createCrashIssue,
  reopen: reopenCrashIssue,
  comment: commentOnCrashIssue,
  updateComment: updateCrashComment,
});
