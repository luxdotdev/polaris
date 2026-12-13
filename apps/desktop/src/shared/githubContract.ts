/**
 * The `github.*` IPC inputs as Effect Schemas, spread into `RequestInputs` and
 * `SubscriptionInputs`. The renderer imports this for types only; the views it
 * gets back are in `github.ts`.
 */
import { Schema } from "effect";
import type {
  CheckoutStateView,
  CompareView,
  GitHubAccountsView,
  PullDetailView,
  PullListView,
  StartedSignIn,
  SubmittedReview,
} from "./github.ts";
import {
  type MergeResult,
  type PullActionsView,
  REVIEWER_PATTERN,
  type ReviewerView,
} from "./githubActions.ts";

const Name = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+$/));

/** A hostname: `github.com` or a GitHub Enterprise host. */
const Host = Schema.String.check(
  Schema.isPattern(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
  )
);

export const RepoRef = Schema.Struct({ host: Schema.optionalKey(Host), owner: Name, name: Name });

export const WorkspaceRef = Schema.Struct({ hostKey: Schema.String, workspaceId: Schema.String });

export const PullRef = Schema.Struct({
  repo: RepoRef,
  number: Schema.Int.check(Schema.isGreaterThan(0)),
});

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,64}$/));

const PullOp = { pull: PullRef, pullId: Schema.String };

const DiffSide = Schema.Literals(["left", "right"]);

const AccountId = Schema.Int;

const Reviewer = Schema.String.check(Schema.isPattern(REVIEWER_PATTERN));

const ReviewerChange = Schema.Struct({
  pull: PullRef,
  users: Schema.Array(Reviewer),
  teams: Schema.Array(Reviewer),
});

const MergeFields = {
  ...PullOp,
  method: Schema.Literals(["merge", "squash", "rebase"]),
  title: Schema.String,
  body: Schema.String,
  expectedHeadOid: Sha,
};

export const GitHubRequestInputs = {
  /** Starts the device flow on `host` (github.com when absent); the code also arrives on `github.accounts`. */
  "github.signIn.start": Schema.Struct({ host: Schema.optionalKey(Host) }),
  /** Adds a GitHub Enterprise host (or its URL) with the client ID of the OAuth App registered there. */
  "github.hosts.add": Schema.Struct({ host: Schema.String, clientId: Schema.String }),
  /** Removes an Enterprise host, signing its accounts out here. */
  "github.hosts.remove": Schema.Struct({ host: Host }),
  "github.signIn.cancel": Schema.Struct({}),
  /** Forgets the account and its tokens here; revoking is on GitHub (`manageUrl`). */
  "github.accounts.remove": Schema.Struct({ accountId: AccountId }),
  "github.accounts.reorder": Schema.Struct({ accountIds: Schema.Array(AccountId) }),
  /** Null clears the mapping. */
  "github.routing.setOwner": Schema.Struct({
    host: Schema.optionalKey(Host),
    owner: Name,
    accountId: Schema.NullOr(AccountId),
  }),
  "github.routing.setWorkspace": Schema.Struct({
    workspace: WorkspaceRef,
    accountId: Schema.NullOr(AccountId),
  }),
  /** Every Workspace on every Host with its git remote URLs: the PR list's repositories. */
  "github.watch": Schema.Struct({
    workspaces: Schema.Array(
      Schema.Struct({ workspace: WorkspaceRef, remotes: Schema.Array(Schema.String) })
    ),
  }),
  /** Polls now and searches every account. */
  "github.refresh": Schema.Struct({}),
  /** Checks a blocked repository again (after requesting access or starting SSO). */
  "github.recheck": Schema.Struct({ repo: RepoRef }),
  "github.pull.comment": Schema.Struct({ pull: PullRef, body: Schema.String }),
  "github.bot.command": Schema.Struct({
    pull: PullRef,
    bot: Name,
    command: Schema.Literals(["review", "retry", "memory"]),
    text: Schema.optionalKey(Schema.String),
  }),
  "github.pull.publishDescription": Schema.Struct({ ...PullOp, body: Schema.String, head: Sha }),
  "github.pull.detail": Schema.Struct({
    pull: PullRef,
    refresh: Schema.optionalKey(Schema.Boolean),
  }),
  /** The commits between two of a pull request's commits (a Review Checkout's and the head). */
  "github.pull.compare": Schema.Struct({ repo: RepoRef, base: Sha, head: Sha }),
  "github.pull.create": Schema.Struct({
    repo: RepoRef,
    head: Schema.String,
    base: Schema.String,
    title: Schema.String.check(Schema.isMinLength(1)),
    body: Schema.String,
    draft: Schema.Boolean,
    /** The Workspace it's opened from: its account override wins (ENG-185). */
    workspace: Schema.optionalKey(WorkspaceRef),
  }),
  "github.review.addThread": Schema.Struct({
    ...PullOp,
    commitOid: Schema.NullOr(Schema.String),
    path: Schema.String,
    body: Schema.String,
    subjectType: Schema.Literals(["line", "file"]),
    line: Schema.NullOr(Schema.Int),
    side: DiffSide,
    startLine: Schema.NullOr(Schema.Int),
    startSide: Schema.NullOr(DiffSide),
  }),
  "github.review.reply": Schema.Struct({ ...PullOp, threadId: Schema.String, body: Schema.String }),
  "github.review.resolve": Schema.Struct({
    pull: PullRef,
    threadId: Schema.String,
    resolved: Schema.Boolean,
  }),
  /** A null body deletes the comment. */
  "github.review.editComment": Schema.Struct({
    pull: PullRef,
    commentId: Schema.String,
    body: Schema.NullOr(Schema.String),
  }),
  "github.review.submit": Schema.Struct({
    ...PullOp,
    event: Schema.Literals(["approve", "request-changes", "comment"]),
    body: Schema.String,
  }),
  "github.review.discard": Schema.Struct(PullOp),
  "github.files.setViewed": Schema.Struct({
    ...PullOp,
    path: Schema.String,
    viewed: Schema.Boolean,
  }),
  /** The pull request's merge state and reviewers, fresh from GitHub. */
  "github.pull.actions": Schema.Struct({ pull: PullRef }),
  "github.reviewers.search": Schema.Struct({ pull: PullRef, query: Schema.String }),
  "github.reviewers.request": ReviewerChange,
  "github.reviewers.remove": ReviewerChange,
  "github.pull.merge": Schema.Struct({
    ...MergeFields,
    /** Delete the head branch afterwards, when nothing keeps it. */
    deleteBranch: Schema.Boolean,
  }),
  /** Turns auto-merge on (GitHub merges once it can) or off. */
  "github.pull.autoMerge": Schema.Struct({ ...MergeFields, enable: Schema.Boolean }),
  /** Puts a head branch deleted after a merge back (`repo`: `owner/name` it lived in). */
  "github.branch.restore": Schema.Struct({
    repo: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)),
    host: Schema.optionalKey(Host),
    name: Schema.String.check(Schema.isMinLength(1)),
    sha: Sha,
  }),
  /**
   * Pull requests watched for merge, close and new commits: every Review Checkout's, or
   * (`group: "sessions"`) every accepted Agent Session's. Each group replaces only itself.
   */
  "github.checkouts.watch": Schema.Struct({
    checkouts: Schema.Array(
      Schema.Struct({ key: Schema.String, pull: PullRef, pullId: Schema.String })
    ),
    group: Schema.optionalKey(Schema.Literals(["checkouts", "sessions"])),
  }),
} as const;

export interface GitHubRequestOutputs {
  "github.signIn.start": StartedSignIn;
  "github.signIn.cancel": null;
  "github.hosts.add": { readonly host: string };
  "github.hosts.remove": null;
  "github.accounts.remove": null;
  "github.accounts.reorder": null;
  "github.routing.setOwner": null;
  "github.routing.setWorkspace": null;
  "github.watch": null;
  "github.refresh": null;
  "github.recheck": null;
  "github.pull.comment": { readonly id: string; readonly url: string };
  "github.bot.command": null;
  "github.pull.publishDescription": { readonly hash: string };
  "github.pull.detail": PullDetailView;
  "github.pull.compare": CompareView;
  "github.pull.create": { readonly id: string; readonly number: number; readonly url: string };
  "github.review.addThread": { readonly threadId: string; readonly reviewId: string };
  "github.review.reply": { readonly commentId: string };
  "github.review.resolve": null;
  "github.review.editComment": null;
  "github.review.submit": SubmittedReview;
  "github.review.discard": null;
  /** The detail revision main had stamped when GitHub took the mark; later details saw it. */
  "github.files.setViewed": { readonly revision: number };
  "github.checkouts.watch": null;
  "github.pull.actions": PullActionsView;
  "github.reviewers.search": ReadonlyArray<ReviewerView>;
  "github.reviewers.request": null;
  "github.reviewers.remove": null;
  "github.pull.merge": MergeResult;
  "github.pull.autoMerge": null;
  "github.branch.restore": null;
}

export const GitHubSubscriptionInputs = {
  "github.details": Schema.Struct({}),
  /** The accounts for Settings, with any sign-in in progress; the whole view on every change. */
  "github.accounts": Schema.Struct({}),
  /** The pull request list with each repository's access state. */
  "github.pulls": Schema.Struct({}),
  /** The watched Review Checkouts' pull request states, after every poll. */
  "github.checkouts": Schema.Struct({}),
} as const;

export interface GitHubSubscriptionItems {
  "github.details": ReadonlyArray<PullDetailView>;
  "github.accounts": GitHubAccountsView;
  "github.pulls": PullListView;
  "github.checkouts": ReadonlyArray<CheckoutStateView>;
}
