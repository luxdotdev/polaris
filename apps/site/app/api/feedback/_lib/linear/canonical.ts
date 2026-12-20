import { LinearIssueIdentifier, type CrashSignature } from "@polaris/feedback";
import { Schema } from "effect";
import { crashIssueUuid } from "../../crashes/_lib/format";
import { linear } from "./client";
import { signatureLine } from "./search";

const PageInfo = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});

const Relations = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      type: Schema.String,
      relatedIssue: Schema.Struct({ id: Schema.String }),
    })
  ),
  pageInfo: PageInfo,
});

const Issue = Schema.Struct({
  id: Schema.String,
  identifier: LinearIssueIdentifier,
  description: Schema.NullOr(Schema.String),
  state: Schema.Struct({ name: Schema.String, type: Schema.String }),
  completedAt: Schema.NullOr(Schema.String),
  canceledAt: Schema.NullOr(Schema.String),
  relations: Relations,
});

const Matches = Schema.Struct({
  issues: Schema.Struct({ nodes: Schema.Array(Issue), pageInfo: PageInfo }),
});

function nextPage(info: typeof PageInfo.Type, seen: Set<string>) {
  if (!info.hasNextPage) return null;
  const cursor = info.endCursor;

  if (!cursor || seen.has(cursor)) throw new Error("Invalid Linear crash page");
  seen.add(cursor);

  return cursor;
}

async function findIssue(id: string, marker?: string) {
  const seen = new Set<string>();

  const filter = {
    team: { key: { eq: "ENG" } },
    ...(marker ? { description: { startsWith: marker } } : { id: { eq: id } }),
  };

  let after: string | null = null;

  do {
    const page: typeof Matches.Type = await linear(
      `query FeedbackCrash($filter: IssueFilter!, $after: String) {
        issues(first: 20, after: $after, filter: $filter) {
          nodes {
            id identifier description completedAt canceledAt state { name type }
            relations(first: 20) {
              nodes { type relatedIssue { id } } pageInfo { hasNextPage endCursor }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { filter, after },
      Matches
    );

    const issue = page.issues.nodes.find((node) => node.id === id);

    if (issue && (!marker || issue.description?.split(/\r?\n/, 1)[0] === marker)) return issue;
    after = nextPage(page.issues.pageInfo, seen);
  } while (after);

  return null;
}

async function duplicateTarget(issue: typeof Issue.Type) {
  const seen = new Set<string>();
  let page = issue.relations;

  while (true) {
    const duplicate = page.nodes.find((relation) => relation.type === "duplicate");

    if (duplicate) return duplicate.relatedIssue.id;
    const after = nextPage(page.pageInfo, seen);

    if (!after) return null;

    const result = await linear(
      `query FeedbackDuplicateRelations($id: String!, $after: String!) {
        issue(id: $id) {
          relations(first: 50, after: $after) {
            nodes { type relatedIssue { id } } pageInfo { hasNextPage endCursor }
          }
        }
      }`,
      { id: issue.id, after },
      Schema.Struct({ issue: Schema.Struct({ relations: Relations }) })
    );

    page = result.issue.relations;
  }
}

/** Start only at the cron-owned marker, then follow Linear's outgoing Duplicate relations within ENG. */
export async function canonicalIssue(signature: CrashSignature) {
  let issue = await findIssue(crashIssueUuid(signature), signatureLine(signature));

  if (!issue) return null;

  const seen = new Set<string>();

  while (true) {
    seen.add(issue.id);
    const target = await duplicateTarget(issue);

    if (!target) {
      const { id, identifier, state, completedAt, canceledAt } = issue;

      if (state.name.toLowerCase() === "duplicate" || state.type === "duplicate")
        throw new Error("Missing Linear crash duplicate target");

      return { id, identifier, state, completedAt, canceledAt };
    }

    if (seen.has(target)) throw new Error("Cyclic Linear crash duplicate");
    issue = await findIssue(target);

    if (!issue) throw new Error("Missing Linear crash duplicate target");
  }
}
