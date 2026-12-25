import { forEveryCombination } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import type { Bucket } from "../model/usage.ts";
import {
  HostQuery,
  hostQueryOf,
  NO_QUERIES,
  pendingAsk,
  PlanLimitsBody,
  planLimitsBodyOf,
  type QueryInput,
  queryAnswered,
  queryFor,
  ScopeQuery,
  scopeQueryOf,
  TokensBody,
  tokensBodyOf,
  type UsageQueries,
} from "./usageQueries.ts";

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

const IN: QueryInput = { hostKey: "mac", epoch: 1, days: 30, change: 0 };

// SAFETY: these tests read only how many buckets an answer holds.
const BUCKETS: ReadonlyArray<Bucket> = [{} as Bucket, {} as Bucket];

/** Asks `input` and lands `outcome` for it, as the page does. */
const land = (queries: UsageQueries, input: QueryInput, ok: boolean): UsageQueries => {
  const asked = queryFor(queries, input);

  return queryAnswered(
    asked,
    pendingAsk(asked, input),
    ok
      ? {
          ok: true,
          value: { buckets: BUCKETS, indexing: false, codexbarFound: false, feedSeen: 0 },
        }
      : { ok: false, error: "Timed out" }
  );
};

const shown = (queries: UsageQueries, input: QueryInput) => {
  const view = hostQueryOf(queries, input);

  return HostQuery.$is("Answered")(view) ? `Answered ${view.buckets.length}` : view._tag;
};

describe("hostQueryOf (13-1, 14-4)", () => {
  test("a first query that fails is Failed; one that answers is Answered", () => {
    expect(shown(land(NO_QUERIES, IN, false), IN)).toBe("Failed");
    expect(shown(land(NO_QUERIES, IN, true), IN)).toBe("Answered 2");
  });

  test("a re-query or a reconnect keeps the last answer while out and after it fails", () => {
    const answered = land(NO_QUERIES, IN, true);

    for (const next of [
      { ...IN, change: 1 },
      { ...IN, epoch: 2 },
    ]) {
      expect(shown(queryFor(answered, next), next)).toBe("Answered 2");
      expect(shown(land(answered, next, false), next)).toBe("Answered 2");
    }
  });

  test("another range drops the last answer: Loading, then Failed if it fails", () => {
    const answered = land(NO_QUERIES, IN, true);
    const ninety = { ...IN, days: 90 as const };

    expect(shown(queryFor(answered, ninety), ninety)).toBe("Loading");
    expect(shown(land(answered, ninety, false), ninety)).toBe("Failed");
  });
});

describe("planLimitsBodyOf (13-1)", () => {
  test("rows whenever there are limits; with none, off says so, else 'none reported' once heard", () => {
    forEveryCombination({ heard: [false, true], rows: [0, 2], off: [false, true] }, (input) => {
      const { heard, rows, off } = input;
      const body = planLimitsBodyOf(heard, rows, off);

      expect(PlanLimitsBody.$is("Limits")(body)).toBe(rows > 0);
      expect(PlanLimitsBody.$is("Empty")(body)).toBe(rows === 0 && !off && heard);
      expect(PlanLimitsBody.$is("Reading")(body)).toBe(rows === 0 && !off && !heard);
      expect(PlanLimitsBody.$is("Off")(body)).toBe(rows === 0 && off);
    });
  });

  test("a Host is heard from by an answer or its feed, never by a failure", () => {
    expect(land(NO_QUERIES, IN, false).heard["mac"]).toBeUndefined();
    expect(land(NO_QUERIES, IN, true).heard["mac"]).toBe(true);
  });
});
