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
  sameBook,
  SweepId,
  unknownVulnerability,
  NO_OPEN,
  recordNumber,
  VulnerabilityBookKey,
  VulnerabilityBookSummary,
  VulnerabilityCheckout,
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
    Effect.catchTag("VulnerabilityRefused", (error) =>
      // A Host that cannot read across books answers from the session's own view.
      error.code === BOOK_REFUSALS.confined || error.code === BOOK_REFUSALS.notAvailable
        ? Effect.succeed(null)
        : Effect.fail<VulnerabilityRefused>(error)
    )
  );

/** A book as the session may see it: handles and counts never come from a running Round. */
export const summaryOf = (seen: SeenBooks, key: VulnerabilityBookKey) =>
  visibleBooks(seen).find((book) => sameBook(book.key, key));

/** The book a record lives in: its home. */
export const homeOf = (
  seen: SeenBooks,
  id: VulnerabilityId
): VulnerabilityBookSummary | undefined => {
  const v = resolveVulnerability(seen.book, id);
  const placement = seen.placements.find((one) => one.vulnerabilityId === v?.id);

  return placement === undefined ? undefined : summaryOf(seen, placement.home);
};

/** The book a Sweep was filed in. */
export const sweepBookOf = (seen: SeenBooks, id: SweepId) => {
  const sweep = seen.book.sweeps.get(id);

  return sweep === undefined ? undefined : summaryOf(seen, bookKeyOfSweep(sweep));
};

const unknownFrom = (
  id: VulnerabilityId | SweepId,
  holder: VulnerabilityBookSummary | undefined
) => {
  const { code, message, fix } = unknownVulnerability(id, holder ?? null);

  return rejection(code, message, fix);
};

/** `E-UNKNOWN` for a record, naming the book that holds it when the session may read it. */
export const unknownRecord = (seen: SeenBooks | null, id: VulnerabilityId) =>
  unknownFrom(id, seen === null ? undefined : homeOf(seen, id));

/** `E-UNKNOWN` for a Sweep, naming the book it was filed in when the session may read it. */
export const unknownSweep = (seen: SeenBooks | null, id: SweepId) =>
  unknownFrom(id, seen === null ? undefined : sweepBookOf(seen, id));

/** What a confined session is told for an id its view does not hold, whatever exists elsewhere. */
export const notHere = (id: VulnerabilityId | SweepId) =>
  rejection(
    "E-UNKNOWN",
    `${id} is not visible in this checkout`,
    `Call vulnerabilities to list the ${id.startsWith("S-") ? "Sweeps that ran" : "ones recorded"} here.`
  );

/** A write that stays in a record's own book. */
export const otherCheckout = (id: VulnerabilityId, holder: VulnerabilityBookSummary | undefined) =>
  rejection(
    BOOK_REFUSALS.otherCheckout,
    `${id} is in ${holder === undefined ? "another checkout" : bookLabel(holder)}, not this one: from here you can only record a fix or propose a dismissal`,
    `Call vulnerability_record { id: "${id}", fix } or { id: "${id}", proposeDismissal } on its own; proof, a suggested fix, commits, merges and known stay with sessions working in that checkout.`
  );

/** The selector a handle names: `all`, `workspace`, or a book by any of its Sweeps. */
export const checkoutNamed = (
  seen: SeenBooks,
  handle: string
): Effect.Effect<VulnerabilityCheckout, ConstellationRejected> => {
  if (handle === "all") return Effect.succeed(ALL);

  if (handle === WORKSPACE_HANDLE)
    return Effect.succeed(VulnerabilityCheckout.cases.Workspace.make({}));
  const sweep = Schema.decodeUnknownOption(SweepId)(handle);
  const book = Option.isSome(sweep) ? sweepBookOf(seen, sweep.value) : undefined;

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
export const ownBooks = (own: VulnerabilityBook) => {
  const keys = [...own.sweeps.values()].map(bookKeyOfSweep);

  return (key: VulnerabilityBookKey) => keys.some((mine) => sameBook(mine, key));
};

/**
 * The books as the session may read them: a Worktree's book only when a visible Sweep was
 * filed there, its handle and counts from visible rows, so no running Round shows in a row.
 */
export const visibleBooks = (seen: SeenBooks): ReadonlyArray<VulnerabilityBookSummary> => {
  const sweeps = [...seen.book.sweeps.values()].toSorted(
    (a, b) => recordNumber(a.id) - recordNumber(b.id)
  );

  return seen.books.books.flatMap((book) => {
    const filed = sweeps.filter((sweep) => sameBook(bookKeyOfSweep(sweep), book.key));
    const first = filed[0];

    if (VulnerabilityBookKey.guards.Worktree(book.key) && first === undefined) return [];

    const homed = listed(seen.book).filter((v) => {
      const placement = seen.placements.find((one) => one.vulnerabilityId === v.id);

      return placement !== undefined && sameBook(placement.home, book.key);
    });

    const open = { ...NO_OPEN };

    for (const v of homed) if (v.status === "open") open[v.severity] += 1;

    return [
      new VulnerabilityBookSummary({
        key: book.key,
        state: book.state,
        path: book.path,
        branch: book.branch,
        origin: book.origin,
        removedAt: book.removedAt,
        handle: first === undefined ? WORKSPACE_HANDLE : first.id,
        open,
        records: homed.length,
        sweeps: filed.length,
        lastSweepAt: filed.at(-1)?.startedAt ?? null,
      }),
    ];
  });
};
