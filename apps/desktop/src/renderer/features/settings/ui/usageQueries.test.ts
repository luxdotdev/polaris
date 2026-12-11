import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { HostQuery, ScopeQuery, scopeQueryOf, TokensBody, tokensBodyOf } from "./usageQueries.ts";

const HOST = {
  loading: HostQuery.Loading(),
  failed: HostQuery.Failed({ message: "Timed out" }),
  answered: HostQuery.Answered({ buckets: [], indexing: false, codexbarFound: false }),
  absent: null,
} as const;

type HostKind = keyof typeof HOST;

const KINDS: ReadonlyArray<HostKind> = ["loading", "failed", "answered", "absent"];

const scopeOf = (a: HostKind, b: HostKind) =>
  scopeQueryOf([HOST[a], HOST[b]].flatMap((h) => (h === null ? [] : [h])));

describe("scopeQueryOf (13-1, 14-4)", () => {
  test("figures as soon as one Host answers; Loading only while nobody has; Failed only when all failed", () => {
    forEveryCombination({ a: KINDS, b: KINDS }, ({ a, b }) => {
      const both = [a, b].filter((k) => k !== "absent");
      const query = scopeOf(a, b);

      expect(ScopeQuery.$is("Answered")(query)).toBe(both.includes("answered"));
      expect(ScopeQuery.$is("Failed")(query)).toBe(
        both.length > 0 && both.every((k) => k === "failed")
      );
      expect(ScopeQuery.$is("Loading")(query)).toBe(
        !both.includes("answered") && (both.length === 0 || both.includes("loading"))
      );

      if (ScopeQuery.$is("Answered")(query)) {
        expect(query.waiting).toBe(both.filter((k) => k === "loading").length);
        expect(query.failed).toBe(both.filter((k) => k === "failed").length);
      }
    });
  });
});

describe("tokensBodyOf (13-1)", () => {
  test("'No tokens' exactly for an answered, empty range not being indexed; figures exactly with tokens", () => {
    forEveryCombination(
      {
        query: [
          ScopeQuery.Loading(),
          ScopeQuery.Failed({ message: "Timed out" }),
          ScopeQuery.Answered({ waiting: 0, failed: 0 }),
          ScopeQuery.Answered({ waiting: 1, failed: 1 }),
        ],
        indexing: [false, true],
        empty: [false, true],
      },
      ({ query, indexing, empty }) => {
        const body = tokensBodyOf(query, indexing, empty);
        const answered = ScopeQuery.$is("Answered")(query);

        expect(TokensBody.$is("Reading")(body)).toBe(ScopeQuery.$is("Loading")(query));
        expect(TokensBody.$is("Failed")(body)).toBe(ScopeQuery.$is("Failed")(query));
        expect(TokensBody.$is("Empty")(body)).toBe(answered && empty && !indexing);
        expect(TokensBody.$is("Indexing")(body)).toBe(answered && empty && indexing);
        expect(TokensBody.$is("Figures")(body)).toBe(answered && !empty);
      }
    );
  });
});
