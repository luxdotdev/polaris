/**
 * What Review's pull request list shows (07-9): the account filter in force, the header's
 * caption, the notice above the rows and the pane in place of them, from one function.
 */
import { Data, Match } from "effect";
import type { AccountSegment } from "../model/list.ts";
import { emptyOf, type GitHubState, githubNoticeOf, showsCaption } from "../model/githubState.ts";

/** The account filter in force: a pick counts only while its segment is offered. */
export const accountFilterOf = (
  accountId: number | null,
  offered: ReadonlyArray<Pick<AccountSegment, "id">>
): number | null => (offered.some((a) => a.id === accountId) ? accountId : null);

export type PullPage = Data.TaggedEnum<{
  /** GitHub hasn't answered yet and nothing else is listed. */
  Loading: Record<never, never>;
  NoKeychain: Record<never, never>;
  SignedOut: Record<never, never>;
  /** GitHub's poll failed before any answer: its notice says why nothing is listed. */
  Unreachable: Record<never, never>;
  NoneOpen: Record<never, never>;
  /** The picked account has nothing open; every account may still have rows. */
  NoneForAccount: { readonly login: string };
  /** Rows, with "Sign in to GitHub" above them when nobody is signed in. */
  Rows: {
    readonly accountNotice: "signed-out" | "no-keychain" | null;
    readonly caption: boolean;
  };
}>;

export const PullPage = Data.taggedEnum<PullPage>();

export interface PullPageInput {
  readonly github: GitHubState;
  /** Rows listed under the filter in force. */
  readonly total: number;
  /** The filter in force (`accountFilterOf`). */
  readonly filter: number | null;
  readonly offered: ReadonlyArray<Pick<AccountSegment, "id" | "login">>;
}

export const pullPageOf = ({ github, total, filter, offered }: PullPageInput): PullPage => {
  if (total > 0) {
    return PullPage.Rows({
      accountNotice: githubNoticeOf(github, total),
      caption: showsCaption(github),
    });
  }

  const picked = offered.find((a) => a.id === filter);

  if (github === "ok" && picked !== undefined) {
    return PullPage.NoneForAccount({ login: picked.login });
  }

  const empty = emptyOf(github, total);

  if (empty === null) return PullPage.Unreachable();

  return Match.value(empty).pipe(
    Match.withReturnType<PullPage>(),
    Match.when("loading", () => PullPage.Loading()),
    Match.when("no-keychain", () => PullPage.NoKeychain()),
    Match.when("signed-out", () => PullPage.SignedOut()),
    Match.when("none", () => PullPage.NoneOpen()),
    Match.exhaustive
  );
};

/** The header's caption: only while GitHub is asked or has answered. */
export const captionShown = (page: PullPage): boolean =>
  PullPage.$match(page, {
    Loading: () => true,
    NoKeychain: () => false,
    SignedOut: () => false,
    Unreachable: () => false,
    NoneOpen: () => true,
    NoneForAccount: () => true,
    Rows: ({ caption }) => caption,
  });
