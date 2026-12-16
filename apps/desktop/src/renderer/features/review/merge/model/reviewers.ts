/**
 * The Reviewers control's words and rows (DESIGN.md, Review → Reviewers): the header's
 * compact label, each review's state, and who can still be asked. Pure.
 */
import { Data } from "effect";
import type {
  ReviewersView,
  ReviewerView,
  ReviewState,
} from "../../../../../shared/githubActions.ts";

/** Everyone asked or who reviewed, once each, asked first. */
export const peopleOf = (view: ReviewersView): ReadonlyArray<string> => [
  ...new Set([...view.requested.map((r) => r.login), ...view.reviewed.map((r) => r.login)]),
];

/** "Request reviewers", the one name, or "3 reviewers". */
export const reviewersLabel = (view: ReviewersView) => {
  const people = peopleOf(view);
  const [only] = people;

  if (only === undefined) return "Request reviewers";

  return people.length === 1 ? only : `${people.length} reviewers`;
};

export const REVIEW_STATE: Readonly<Record<ReviewState, string>> = {
  approved: "approved",
  "changes-requested": "requested changes",
  commented: "commented",
  dismissed: "dismissed",
  pending: "pending",
};

const key = (r: ReviewerView) => `${r.kind}:${r.login.toLowerCase()}`;

/** Who can be asked: GitHub's suggestions, or the search's matches, less the asked and the author. */
export const candidatesOf = (
  view: ReviewersView,
  results: ReadonlyArray<ReviewerView> | null
): ReadonlyArray<ReviewerView> => {
  const asked = new Set(view.requested.map(key));
  const author = view.author?.toLowerCase() ?? null;

  return (results ?? view.suggested).filter(
    (r) => !asked.has(key(r)) && !(r.kind === "user" && r.login.toLowerCase() === author)
  );
};

/** A reviewed person (not the viewer) who isn't asked again yet, so the row offers "Ask again". */
export const canAskAgain = (view: ReviewersView, login: string, viewer: string | null) =>
  login !== viewer &&
  login !== view.author &&
  !view.requested.some((r) => r.kind === "user" && r.login === login);

/** What the Reviewers list shows (08-12): one answer for the query, the search and the access. */
export type ReviewersList = Data.TaggedEnum<{
  /** No triage access: who is asked and who reviewed, nothing to ask. */
  ReadOnly: Record<never, never>;
  /** No query: asked, reviewed, and GitHub's suggestions. */
  People: { readonly suggested: ReadonlyArray<ReviewerView> };
  Searching: Record<never, never>;
  Matches: { readonly matches: ReadonlyArray<ReviewerView> };
  NoMatch: Record<never, never>;
  SearchFailed: { readonly message: string };
}>;

export const ReviewersList = Data.taggedEnum<ReviewersList>();

/** The search, as `useReviewerSearch` answers for the query typed now. */
export type ReviewerSearch =
  | { readonly kind: "idle" }
  | { readonly kind: "searching" }
  | { readonly kind: "ok"; readonly results: ReadonlyArray<ReviewerView> }
  | { readonly kind: "failed"; readonly message: string };

export const reviewersListOf = (
  view: ReviewersView,
  query: string,
  search: ReviewerSearch
): ReviewersList => {
  if (!view.canRequest) return ReviewersList.ReadOnly();

  if (query.trim() === "") return ReviewersList.People({ suggested: candidatesOf(view, null) });

  if (search.kind === "failed") return ReviewersList.SearchFailed({ message: search.message });

  if (search.kind !== "ok") return ReviewersList.Searching();
  const matches = candidatesOf(view, search.results);

  return matches.length === 0 ? ReviewersList.NoMatch() : ReviewersList.Matches({ matches });
};
