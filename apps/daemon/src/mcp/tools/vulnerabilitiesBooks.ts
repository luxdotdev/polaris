/**
 * The Vulnerability tools across books (ADR 0146): which book a handle names, where a record
 * lives, and the `E-UNKNOWN` and `E-OTHER-CHECKOUT` texts. A confined session learns nothing here.
 */
import {
  BOOK_REFUSALS,
  bookKeyOfSweep,
  bookLabel,
  checkoutOfBook,
  type ConstellationRejected,
  type Sweep,
  SweepId,
  unknownVulnerability,
  NO_OPEN,
  recordNumber,
  VulnerabilityBookKey,
  VulnerabilityBookSummary,
  VulnerabilityCheckout,
  type Vulnerability,
  type VulnerabilityId,
  type VulnerabilityRefused,
  WORKSPACE_HANDLE,
} from "@polaris/protocol";
import { Effect, Option, Schema } from "effect";
import {
  listed,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../../store/vulnerabilities.ts";
import type { SeenBooks } from "../../vulnerabilities/service.ts";
import type { SessionTools } from "../sessions/index.ts";
import { rejection } from "./shared.ts";

type Tools = NonNullable<SessionTools["vulnerabilities"]>;

export const ALL = VulnerabilityCheckout.cases.All.make({});

/**
 * Every book as the session may read it; null when it is confined (a pair of a running Round,
 * or a Subagent under one), so no answer depends on what other books hold.
 */
export const acrossBooks = (tools: Tools, sessionId: Parameters<Tools["bookIn"]>[0]) =>
  tools.bookIn(sessionId, ALL).pipe(
    Effect.map(indexBooks),
    Effect.catchTag("VulnerabilityRefused", (error) =>
      error.code === BOOK_REFUSALS.confined
        ? Effect.succeed<BookIndex | null>(null)
        : Effect.fail<VulnerabilityRefused>(error)
    )
  );

/** A book's identity as a map key. */
const keyOf = (key: VulnerabilityBookKey) =>
  VulnerabilityBookKey.match(key, {
    Workspace: () => "",
    Worktree: ({ worktreeId, generation, identity }) =>
      JSON.stringify([worktreeId, generation, identity]),
  });

/**
 * The listed book a Sweep was filed in. A Sweep recorded before checkout identities (ADR 0129)
 * may be listed under its live Worktree's book, which carries the identity the Sweep lacks.
 */
const listedKeyOf = (
  listedKeys: ReadonlyMap<string, VulnerabilityBookKey>,
  sweep: Sweep
): VulnerabilityBookKey => {
  const own = bookKeyOfSweep(sweep);
  const exact = listedKeys.get(keyOf(own));

  if (exact !== undefined || sweep.checkoutIdentity !== undefined || sweep.worktreeId === undefined)
    return exact ?? own;

  return (
    [...listedKeys.values()].find(
      (key) =>
        VulnerabilityBookKey.guards.Worktree(key) &&
        key.worktreeId === sweep.worktreeId &&
        key.generation === (sweep.checkoutGeneration ?? 0)
    ) ?? own
  );
};

/**
 * Every book of one read as the session may see it, indexed once per call: handles and counts
 * come from visible rows only, so no running Round shows in a row.
 */
export interface BookIndex {
  readonly seen: SeenBooks;
  /** The books with a visible Sweep or record, in the listing's order. */
  readonly books: ReadonlyArray<VulnerabilityBookSummary>;
  /** The book a record lives in: its home. */
  readonly homeOf: (id: VulnerabilityId) => VulnerabilityBookSummary | undefined;
  /** The book a Sweep was filed in. */
  readonly sweepBookOf: (id: SweepId) => VulnerabilityBookSummary | undefined;
}

const summarize = (
  book: VulnerabilityBookSummary,
  filed: ReadonlyArray<Sweep>,
  homed: ReadonlyArray<Vulnerability>
) => {
  const open = { ...NO_OPEN };

  for (const v of homed) if (v.status === "open") open[v.severity] += 1;
  const worktree = VulnerabilityBookKey.guards.Worktree(book.key);

  return new VulnerabilityBookSummary({
    key: book.key,
    state: book.state,
    path: book.path,
    branch: book.branch,
    origin: book.origin,
    removedAt: book.removedAt,
    handle: worktree && filed[0] !== undefined ? filed[0].id : WORKSPACE_HANDLE,
    open,
    records: homed.length,
    sweeps: filed.length,
    lastSweepAt: filed.at(-1)?.startedAt ?? null,
  });
};

const push = <A>(map: Map<string, Array<A>>, key: string, value: A) => {
  const list = map.get(key);

  if (list === undefined) map.set(key, [value]);
  else list.push(value);
};

/** One pass over the books, Sweeps and placements of `seen`. */
export const indexBooks = (seen: SeenBooks): BookIndex => {
  const listedKeys = new Map(seen.books.books.map((book) => [keyOf(book.key), book.key]));
  const sweepKeys = new Map<SweepId, string>();
  const filed = new Map<string, Array<Sweep>>();

  const sweeps = [...seen.book.sweeps.values()].toSorted(
    (a, b) => recordNumber(a.id) - recordNumber(b.id)
  );

  for (const sweep of sweeps) {
    const key = keyOf(listedKeyOf(listedKeys, sweep));

    sweepKeys.set(sweep.id, key);
    push(filed, key, sweep);
  }

  const homes = new Map(seen.placements.map((one) => [one.vulnerabilityId, keyOf(one.home)]));
  const homed = new Map<string, Array<Vulnerability>>();

  for (const v of listed(seen.book)) {
    const home = homes.get(v.id);

    if (home !== undefined) push(homed, home, v);
  }

  const byKey = new Map<string, VulnerabilityBookSummary>();

  for (const book of seen.books.books) {
    const key = keyOf(book.key);
    const inBook = filed.get(key) ?? [];

    if (VulnerabilityBookKey.guards.Worktree(book.key) && inBook.length === 0) continue;
    byKey.set(key, summarize(book, inBook, homed.get(key) ?? []));
  }

  const at = (key: string | undefined) => (key === undefined ? undefined : byKey.get(key));

  return {
    seen,
    books: [...byKey.values()],
    homeOf: (id) => at(homes.get(resolveVulnerability(seen.book, id)?.id ?? id)),
    sweepBookOf: (id) => at(sweepKeys.get(id)),
  };
};

const unknownFrom = (
  id: VulnerabilityId | SweepId,
  holder: VulnerabilityBookSummary | undefined
) => {
  const { code, message, fix } = unknownVulnerability(id, holder ?? null);

  return rejection(code, message, fix);
};

/** `E-UNKNOWN` for a record, naming the book that holds it when the session may read it. */
export const unknownRecord = (index: BookIndex | null, id: VulnerabilityId) =>
  unknownFrom(id, index?.homeOf(id));

/** `E-UNKNOWN` for a Sweep, naming the book it was filed in when the session may read it. */
export const unknownSweep = (index: BookIndex | null, id: SweepId) =>
  unknownFrom(id, index?.sweepBookOf(id));

/** What a confined session is told for an id its view lacks, the same as for a missing id. */
export const notHere = (id: VulnerabilityId | SweepId) => unknownFrom(id, undefined);

/** A write that stays in a record's own book. */
export const otherCheckout = (id: VulnerabilityId, holder: VulnerabilityBookSummary | undefined) =>
  rejection(
    BOOK_REFUSALS.otherCheckout,
    `${id} is in ${holder === undefined ? "another checkout" : bookLabel(holder)}, not this one: from here you can only record a fix or propose a dismissal`,
    `Call vulnerability_record { id: "${id}", fix } or { id: "${id}", proposeDismissal } on its own; proof, a suggested fix, commits, merges and known stay with sessions working in that checkout.`
  );

/** The selector a handle names: `all`, `workspace`, or a book by any of its Sweeps. */
export const checkoutNamed = (
  index: BookIndex,
  handle: string
): Effect.Effect<VulnerabilityCheckout, ConstellationRejected> => {
  if (handle === "all") return Effect.succeed(ALL);

  if (handle === WORKSPACE_HANDLE)
    return Effect.succeed(VulnerabilityCheckout.cases.Workspace.make({}));
  const sweep = Schema.decodeUnknownOption(SweepId)(handle);
  const book = Option.isSome(sweep) ? index.sweepBookOf(sweep.value) : undefined;

  return book === undefined
    ? Effect.fail(
        rejection(
          BOOK_REFUSALS.unknownCheckout,
          `No checkout of this workspace holds Sweep ${handle}`,
          'Call vulnerabilities { checkout: "all" } to list the books and their handles.'
        )
      )
    : Effect.succeed(checkoutOfBook(book.key));
};

/** The books the caller's own Sweeps were filed in: rows there need no book named. */
export const ownBooks = (index: BookIndex, own: VulnerabilityBook) => {
  const mine = new Set(
    [...own.sweeps.keys()].flatMap((id) => {
      const book = index.sweepBookOf(id);

      return book === undefined ? [] : [keyOf(book.key)];
    })
  );

  return (key: VulnerabilityBookKey) => mine.has(keyOf(key));
};
