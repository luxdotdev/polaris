/**
 * 8 MiB snapshot parting and cursor paging tests, including a real-scale >8 MiB multi-book test.
 */
import { expect, test } from "bun:test";
import {
  DomainEvent,
  SessionId,
  VULNERABILITY_LIMITS,
  Vulnerability,
  VulnerabilityCheckout,
  VulnerabilityFeedItem,
  VulnerabilityList,
  VulnerabilityRpcs,
  Worktree,
} from "@polaris/protocol";
import { Effect, Layer, Result, Schema, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { worktreeIdFor } from "../engine/decider.ts";
import { EventStore } from "../store/EventStore.ts";
import { listBooks, selectBooks } from "./books.ts";
import { draft } from "./decider.testing.ts";
import { fingerprintsOf } from "./fingerprint.ts";
import {
  LIST_BUDGET_BYTES,
  measureBooksBytes,
  measureItemBytes,
  measurePlacementBytes,
} from "./listSize.ts";
import { pageList, snapshotFeedItems } from "./parts.ts";
import { VulnerabilityRpcsLive } from "./rpc.ts";
import {
  as,
  FINDER,
  finish,
  fixtureSession,
  HOME,
  layerAt,
  seed,
  start,
  VERIFIER,
} from "./service.testing.ts";
import { VulnerabilityCommand } from "./commands.ts";

const served = () => Layer.provideMerge(VulnerabilityRpcsLive, layerAt(":memory:"));

const encodeFeedItem = Schema.encodeSync(VulnerabilityFeedItem);

const encodeList = Schema.encodeSync(VulnerabilityList);

const encodeBooks = Schema.encodeSync(
  Schema.Struct({ books: VulnerabilityFeedItem.cases.Snapshot.fields.books })
);

const utf8JsonBytes = <A>(value: A) => Buffer.byteLength(JSON.stringify(value));

/** Control characters expand 6x in JSON: ~144 KB per record, matching `listSize.test.ts`. */
const escaped = "\u0001".repeat(VULNERABILITY_LIMITS.text);

const heavyDraft = (label: string, n: number) => ({
  ...draft(`${label} flaw ${n}`, "high", `src/${label}/flaw-${n}.ts`),
  description: escaped,
  attackScenario: escaped,
  suggestedFix: escaped,
});

const recordHeavy = (sessionId: SessionId, label: string, n: number) => {
  const item = heavyDraft(label, n);

  return as(
    sessionId,
    VulnerabilityCommand.Record({
      draft: item,
      fingerprints: fingerprintsOf(item, null),
      known: null,
    })
  );
};

test("measurePlacementBytes and measureBooksBytes match exact UTF-8 JSON bytes", async () => {
  const wtPath = '/code/ws-home.worktrees/unicode-日本語-"quoted"';
  const wtId = worktreeIdFor(wtPath);
  const wtSession = SessionId.make("s-unicode");

  const { books, selected } = await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      const store = yield* EventStore;

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorktreeDetected.make({
              worktree: new Worktree({
                id: wtId,
                workspaceId: HOME,
                path: wtPath,
                branch: "feat/é-中文",
                head: "0123456789012345678901234567890123456789",
                createdBySessionId: wtSession,
                isMain: false,
              }),
            }),
            DomainEvent.cases.SessionCreated.make({
              session: fixtureSession(wtSession, HOME, "claude", "claude-opus-5-5", {
                cwd: wtPath,
                worktreeId: wtId,
              }),
            }),
          ]),
      });

      yield* start(wtSession, "unicode");
      yield* recordHeavy(wtSession, "u", 1);
      yield* finish(wtSession);

      const model = yield* store.model;

      return {
        books: yield* listBooks(model, HOME),
        selected: yield* selectBooks(model, HOME, VulnerabilityCheckout.cases.All.make({})),
      };
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

  const placement = selected.placements[0]!;
  const vuln = [...selected.book.vulnerabilities.values()][0]!;
  const sweep = [...selected.book.sweeps.values()][0]!;

  expect(measureItemBytes(vuln)).toBe(utf8JsonBytes(Schema.encodeSync(Vulnerability)(vuln)));
  expect(measureItemBytes(sweep)).toBe(
    utf8JsonBytes(encodeList(new VulnerabilityList({ vulnerabilities: [], sweeps: [sweep] }))) -
      Buffer.byteLength('{"vulnerabilities":[],"sweeps":[]}')
  );
  expect(measurePlacementBytes(placement)).toBe(utf8JsonBytes(placement));
  expect(measureBooksBytes(books)).toBe(
    utf8JsonBytes(encodeBooks({ books })) - Buffer.byteLength('{"books":}')
  );
});

test("all checkouts over 8 MiB pages via list cursor and parts watch snapshots, every item strictly within 8 MiB", async () => {
  // Two books each holding ~5.5 MiB (~38 heavy records * 144 KB) => ~11 MiB total for All.
  const PER_BOOK = 38;
  const wtPath = "/code/ws-home.worktrees/scale-book";
  const wtId = worktreeIdFor(wtPath);
  const wtSession = SessionId.make("s-scale");
  const wtOther = SessionId.make("s-scale-more");

  const result = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seed;
        const store = yield* EventStore;

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              DomainEvent.cases.WorktreeDetected.make({
                worktree: new Worktree({
                  id: wtId,
                  workspaceId: HOME,
                  path: wtPath,
                  branch: "scale/test",
                  head: "0123456789012345678901234567890123456789",
                  createdBySessionId: wtSession,
                  isMain: false,
                }),
              }),
              ...[wtSession, wtOther].map((id) =>
                DomainEvent.cases.SessionCreated.make({
                  session: fixtureSession(id, HOME, "claude", "claude-opus-5-5", {
                    cwd: wtPath,
                    worktreeId: wtId,
                  }),
                })
              ),
            ]),
        });

        // Two sessions a book: one may fill only half of it (V-402).
        for (const [id, name] of [
          [FINDER, "root"],
          [VERIFIER, "root-more"],
          [wtSession, "wt"],
          [wtOther, "wt-more"],
        ] as const) {
          yield* start(id, `${name}-scale`);

          for (let i = 0; i < PER_BOOK / 2; i += 1) yield* recordHeavy(id, name, i);
          yield* finish(id);
        }

        const rpc = yield* RpcTest.makeClient(VulnerabilityRpcs);
        const allSelector = VulnerabilityCheckout.cases.All.make({});

        // 1. Page through vulnerabilities.list({ checkout: All }) with cursor.
        const pages: Array<VulnerabilityList> = [];
        let cursor: string | undefined;

        for (let guard = 0; guard < 20; guard += 1) {
          const page = yield* rpc["vulnerabilities.list"](
            cursor === undefined
              ? { workspaceId: HOME, checkout: allSelector }
              : { workspaceId: HOME, checkout: allSelector, cursor }
          );

          pages.push(page);

          if (page.next === null || page.next === undefined) break;
          cursor = page.next;
        }

        // 2. Collect the initial parted Snapshot from vulnerabilities.watch({ checkout: All }).
        const watchParts = yield* rpc["vulnerabilities.watch"]({
          workspaceId: HOME,
          checkout: allSelector,
        }).pipe(
          Stream.takeUntil(
            (item) => VulnerabilityFeedItem.guards.Snapshot(item) && item.part?.remaining === 0
          ),
          Stream.runCollect
        );

        const badCursor = yield* Effect.result(
          rpc["vulnerabilities.list"]({
            workspaceId: HOME,
            checkout: allSelector,
            cursor: "not-a-cursor",
          })
        );

        return { pages, watchParts, badCursor };
      })
    ).pipe(Effect.provide(served()))
  );

  // Must require multiple pages and multiple snapshot parts because combined size > 8 MiB.
  expect(result.pages.length).toBeGreaterThanOrEqual(2);
  expect(result.pages[result.pages.length - 1]!.next).toBeNull();

  const pagedVulns = result.pages.flatMap((p) => p.vulnerabilities);
  const pagedSweeps = result.pages.flatMap((p) => p.sweeps);
  const pagedPlacements = result.pages.flatMap((p) => p.placements ?? []);

  expect(pagedVulns).toHaveLength(PER_BOOK * 2);
  expect(new Set(pagedVulns.map((x) => x.id)).size).toBe(PER_BOOK * 2);
  expect(pagedSweeps.map((s) => String(s.id))).toEqual(["S-1", "S-2", "S-3", "S-4"]);
  expect(pagedPlacements).toHaveLength(PER_BOOK * 2);

  for (const page of result.pages) {
    const wireBytes = utf8JsonBytes(encodeList(page));

    expect(wireBytes).toBeLessThanOrEqual(LIST_BUDGET_BYTES);
  }

  expect(result.watchParts.length).toBeGreaterThanOrEqual(2);

  const watchVulns: Array<Vulnerability> = [];
  const watchSweeps: Array<string> = [];
  const watchPlacements: Array<string> = [];

  for (const [index, item] of result.watchParts.entries()) {
    expect(VulnerabilityFeedItem.guards.Snapshot(item)).toBe(true);
    const wireBytes = utf8JsonBytes(encodeFeedItem(item));

    expect(wireBytes).toBeLessThanOrEqual(LIST_BUDGET_BYTES);

    if (VulnerabilityFeedItem.guards.Snapshot(item)) {
      expect(item.part).toEqual({
        index,
        remaining: result.watchParts.length - 1 - index,
      });
      expect(item.books !== undefined).toBe(index === 0);
      watchVulns.push(...item.list.vulnerabilities);
      watchSweeps.push(...item.list.sweeps.map((s) => String(s.id)));
      watchPlacements.push(...(item.list.placements ?? []).map((p) => String(p.vulnerabilityId)));
    }
  }

  expect(watchVulns).toHaveLength(PER_BOOK * 2);
  expect(new Set(watchVulns.map((x) => x.id)).size).toBe(PER_BOOK * 2);
  expect(watchSweeps).toEqual(["S-1", "S-2", "S-3", "S-4"]);
  expect(watchPlacements).toHaveLength(PER_BOOK * 2);

  expect(Result.isFailure(result.badCursor) ? result.badCursor.failure : null).toMatchObject({
    code: "E-CURSOR",
  });
});

test("snapshotFeedItems accounts for Snapshot.books overhead so part 0 never crosses the budget", async () => {
  const { items, booksBytes } = await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      yield* start(FINDER, "near-budget");
      yield* recordHeavy(FINDER, "fit", 1);
      yield* recordHeavy(FINDER, "fit", 2);
      yield* finish(FINDER);

      const store = yield* EventStore;
      const model = yield* store.model;
      const books = yield* listBooks(model, HOME);
      const selected = yield* selectBooks(model, HOME, VulnerabilityCheckout.cases.All.make({}));
      const [whole] = yield* snapshotFeedItems(selected, books);
      // One byte short of both records with books: they fit together only if books are ignored.
      const tightBudget = utf8JsonBytes(encodeFeedItem(whole!)) - 1;
      const items = yield* snapshotFeedItems(selected, books, tightBudget);

      return { items, booksBytes: tightBudget };
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

  expect(items.length).toBeGreaterThanOrEqual(2);

  for (const item of items)
    expect(utf8JsonBytes(encodeFeedItem(item))).toBeLessThanOrEqual(booksBytes);
});

test("pageList returns empty page with next: null for an empty selection", async () => {
  const page = await Effect.runPromise(
    Effect.gen(function* () {
      yield* seed;
      const store = yield* EventStore;

      const selected = yield* selectBooks(
        yield* store.model,
        HOME,
        VulnerabilityCheckout.cases.Workspace.make({})
      );

      return yield* pageList(selected);
    }).pipe(Effect.provide(layerAt(":memory:")))
  );

  expect(page.vulnerabilities).toEqual([]);
  expect(page.sweeps).toEqual([]);
  expect(page.placements).toEqual([]);
  expect(page.next).toBeNull();
});
