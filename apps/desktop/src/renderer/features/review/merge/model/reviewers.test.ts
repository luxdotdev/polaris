import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { ReviewersView } from "../../../../../shared/githubActions.ts";
import {
  canAskAgain,
  candidatesOf,
  type ReviewerSearch,
  ReviewersList,
  reviewersLabel,
  reviewersListOf,
} from "./reviewers.ts";

const VIEW: ReviewersView = {
  requested: [
    { kind: "user", login: "ada", name: "Ada" },
    { kind: "team", login: "platform", name: "Platform" },
  ],
  reviewed: [{ login: "grace", state: "approved", at: null }],
  suggested: [
    { kind: "user", login: "ada", name: "Ada" },
    { kind: "user", login: "lin", name: "Lin" },
    { kind: "user", login: "ken", name: null },
  ],
  canRequest: true,
  author: "lin",
};

describe("reviewers", () => {
  test("the header's label", () => {
    expect(reviewersLabel(VIEW)).toBe("3 reviewers");
    expect(reviewersLabel({ ...VIEW, requested: [], reviewed: [] })).toBe("Request reviewers");
    expect(reviewersLabel({ ...VIEW, requested: [] })).toBe("grace");
  });

  test("candidates leave out who is asked and the author", () => {
    expect(candidatesOf(VIEW, null).map((r) => r.login)).toEqual(["ken"]);
    expect(
      candidatesOf(VIEW, [
        { kind: "team", login: "platform", name: null },
        { kind: "team", login: "docs", name: null },
      ]).map((r) => r.login)
    ).toEqual(["docs"]);
  });

  test("a reviewer can be asked again unless already asked", () => {
    expect(canAskAgain(VIEW, "grace", "you")).toBe(true);
    expect(canAskAgain(VIEW, "ada", "you")).toBe(false);
    expect(canAskAgain(VIEW, "grace", "grace")).toBe(false);
  });
});

describe("the list", () => {
  const KEN = { kind: "user" as const, login: "ken", name: null };

  const searchOf = (kind: string): ReviewerSearch => {
    if (kind === "ok, matches") return { kind: "ok", results: [KEN] };

    if (kind === "ok, none") return { kind: "ok", results: [] };

    if (kind === "failed") return { kind: "failed", message: "Search failed" };

    return kind === "searching" ? { kind: "searching" } : { kind: "idle" };
  };

  const DOMAINS = {
    canRequest: [false, true],
    query: ["", "  ", "ken"],
    search: ["idle", "searching", "ok, matches", "ok, none", "failed"],
    suggested: [false, true],
  };

  const listOf = (input: {
    readonly canRequest: boolean;
    readonly query: string;
    readonly search: string;
    readonly suggested: boolean;
  }) =>
    reviewersListOf(
      { ...VIEW, canRequest: input.canRequest, suggested: input.suggested ? [KEN] : [] },
      input.query,
      searchOf(input.search)
    );

  test("GitHub's suggestions are listed exactly when nothing is typed and the account can ask", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(ReviewersList.$is("People")(listOf(input))).toBe(
        input.canRequest && input.query.trim() === ""
      );
    });
  });

  test("Matches are listed exactly for a typed query whose own search found someone to ask", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(ReviewersList.$is("Matches")(listOf(input))).toBe(
        input.canRequest && input.query.trim() !== "" && input.search === "ok, matches"
      );
    });
  });

  test("No match is said exactly for a typed query whose own search found no one to ask", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(ReviewersList.$is("NoMatch")(listOf(input))).toBe(
        input.canRequest && input.query.trim() !== "" && input.search === "ok, none"
      );
    });
  });

  test("the list is read-only exactly when the account can't ask", () => {
    forEveryCombination(DOMAINS, (input) => {
      expect(ReviewersList.$is("ReadOnly")(listOf(input))).toBe(!input.canRequest);
    });
  });

  test("a typed query's search is said while out and when it fails, never hidden behind rows", () => {
    forEveryCombination(DOMAINS, (input) => {
      const list = listOf(input);
      const typed = input.canRequest && input.query.trim() !== "";

      expect(ReviewersList.$is("Searching")(list)).toBe(
        typed && (input.search === "idle" || input.search === "searching")
      );
      expect(ReviewersList.$is("SearchFailed")(list)).toBe(typed && input.search === "failed");
    });
  });
});
