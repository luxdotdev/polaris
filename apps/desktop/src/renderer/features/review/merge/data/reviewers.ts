/**
 * Asking for reviews: search the people and teams the account can see (debounced), and add
 * or remove requested reviewers, refreshing the pull request's actions after each.
 */
import { answered, type Answered, answerFor, createActionStore } from "@polaris/view-state";
import { Option } from "effect";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { PullRef } from "../../../../../shared/github.ts";
import type { ReviewerView } from "../../../../../shared/githubActions.ts";
import { polaris } from "../../../bridge.ts";
import { pullKey } from "../../data/pullDetail.ts";
import type { ReviewerSearch } from "../model/reviewers.ts";
import { refreshActions } from "./store.ts";

const SEARCH_DELAY_MS = 200;

export type SearchState = ReviewerSearch;

const plain = (pull: PullRef): PullRef => ({ repo: pull.repo, number: pull.number });

const IDLE: SearchState = { kind: "idle" };

const SEARCHING: SearchState = { kind: "searching" };

/** GitHub's matches for `query`, once typing pauses; idle for an empty query. */
export const useReviewerSearch = (pull: PullRef, query: string): SearchState => {
  const trimmed = query.trim();
  // An answer counts only for the pull request and query it was asked for, not ones since.
  const asked = `${pullKey(pull)}\u0000${trimmed}`;
  const [answer, setAnswer] = useState<Answered<string, SearchState> | null>(null);
  const { owner, name, host } = pull.repo;
  const { number } = pull;

  useEffect(() => {
    if (trimmed === "") return;
    let live = true;

    const repo = host === undefined ? { owner, name } : { host, owner, name };

    const timer = setTimeout(() => {
      void polaris()
        .request("github.reviewers.search", { pull: { repo, number }, query: trimmed })
        .then((result) => {
          if (!live) return;
          setAnswer(
            answered(
              asked,
              result.ok
                ? { kind: "ok", results: result.value }
                : { kind: "failed", message: result.error.message }
            )
          );
        });
    }, SEARCH_DELAY_MS);

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [owner, name, host, number, trimmed, asked]);

  if (trimmed === "") return IDLE;

  return Option.getOrElse(answerFor(answer, asked), () => SEARCHING);
};

/** One reviewer change at a time per pull request; its refusal stays until the next. */
const changes = createActionStore<null, string>({ defect: (cause) => String(cause) });

export const useReviewerChange = (pull: PullRef) => {
  const key = pullKey(pull);

  return useSyncExternalStore(changes.subscribe, () => changes.get(key));
};

/** The refusal is dismissed (a new search started). */
export const dismissReviewerRefusal = (pull: PullRef) => changes.reset(pullKey(pull));

/** Asks `reviewer` (or stops asking); `None` when a change for this pull request is still out. */
export const changeReviewer = (pull: PullRef, reviewer: ReviewerView, add: boolean) =>
  changes.run(pullKey(pull), async () => {
    const change = {
      pull: plain(pull),
      users: reviewer.kind === "user" ? [reviewer.login] : [],
      teams: reviewer.kind === "team" ? [reviewer.login] : [],
    };

    const result = await polaris().request(
      add ? "github.reviewers.request" : "github.reviewers.remove",
      change
    );

    await refreshActions(pull);

    return result.ok
      ? { ok: true as const, value: null }
      : { ok: false as const, error: result.error.message };
  });

/** A test's teardown. */
export const clearReviewerChanges = () => changes.clear();
