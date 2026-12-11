/**
 * `vulnerabilities` over one or every book of the Workspace, reads by id that resolve across
 * books, and a fix or dismissal proposal on another book's record (ADR 0146).
 */
import {
  bookLabel,
  type ConstellationRejected,
  type NotFound,
  rankVulnerabilities,
  recordNumber,
  type SessionId,
  type SweepId,
  type Vulnerability,
  type VulnerabilityBookSummary,
  type VulnerabilityId,
  type VulnerabilityRefused,
  VulnerabilityStatus,
  VulnerabilityToolView,
} from "@polaris/protocol";
import { Effect, Match, Predicate } from "effect";
import type { ServiceError } from "../../services.ts";
import {
  listed,
  resolveVulnerability,
  type VulnerabilityBook,
} from "../../store/vulnerabilities.ts";
import { locationKey } from "../../vulnerabilities/fingerprint.ts";
import type { SeenBooks } from "../../vulnerabilities/service.ts";
import type { SessionTools } from "../sessions/index.ts";
import { text } from "./session.ts";
import { rejection } from "./shared.ts";
import {
  ALL,
  acrossBooks,
  checkoutNamed,
  homeOf,
  notHere,
  otherCheckout,
  ownBooks,
  sweepBookOf,
  unknownRecord,
  unknownSweep,
  visibleBooks,
} from "./vulnerabilitiesBooks.ts";
import type { UpdateInput } from "./vulnerabilitiesInput.ts";
import { detail, listing, sweepDetail, sweepLine } from "./vulnerabilitiesFormat.ts";
import {
  detailFields,
  firstEntries,
  rowView,
  sweepFields,
  sweepView,
  withView,
} from "./vulnerabilitiesView.ts";

const View = VulnerabilityToolView.cases;

export const DEFAULT_LIMIT = 30;

type Tools = NonNullable<SessionTools["vulnerabilities"]>;

type Failure = VulnerabilityRefused | NotFound | ServiceError;

export const failed = (error: Failure): ConstellationRejected =>
  Match.value(error).pipe(
    Match.tag("VulnerabilityRefused", (e) => rejection(e.code, e.message, e.fix)),
    Match.tag("NotFound", (e) =>
      rejection(
        "E-NOT-FOUND",
        `No ${e.what} "${e.id}" on this Host`,
        "Call vulnerabilities to see what is recorded in this checkout."
      )
    ),
    Match.tag("ServiceError", () =>
      rejection("E-STORE", "The Vulnerabilities couldn't be saved", "Try again shortly.")
    ),
    Match.exhaustive
  );

export interface Query {
  readonly status?: VulnerabilityStatus | "all";
  readonly path?: string;
  readonly id?: VulnerabilityId;
  readonly sweep?: SweepId;
  readonly limit?: number;
  readonly checkout?: string;
}

const matching = (book: VulnerabilityBook, input: Query) => {
  const status = input.status ?? "open";

  return listed(book).filter(
    (v) =>
      (status === "all" || v.status === status) &&
      (input.path === undefined ||
        v.locations.some((location) => locationKey(location).includes(input.path ?? "")))
  );
};

/** How a listing names the books it spans. */
interface Placed {
  /** The handle of a record's book, when it is not the caller's own. */
  readonly bookOf: (v: Vulnerability) => VulnerabilityBookSummary | undefined;
  readonly checkout: string;
  /** With `all`: the books holding records. */
  readonly books: ReadonlyArray<VulnerabilityBookSummary>;
}

const openWords = (book: VulnerabilityBookSummary) => {
  const parts = (["critical", "high", "medium", "low"] as const).flatMap((level) =>
    book.open[level] === 0 ? [] : [`${book.open[level]} ${level}`]
  );

  return parts.length === 0 ? "none open" : parts.join(", ");
};

const bookRows = (books: ReadonlyArray<VulnerabilityBookSummary>) =>
  books.length === 0
    ? []
    : [
        `Checkouts holding records (${books.length}); pass a handle as checkout to read one:`,
        ...books
          .slice(0, DEFAULT_LIMIT)
          .map((book) => `${book.handle} · ${bookLabel(book)} · ${openWords(book)}`),
      ];

export const overview = (book: VulnerabilityBook, input: Query, placed?: Placed) => {
  const found = matching(book, input);
  const status = input.status ?? "open";
  const limit = input.limit ?? DEFAULT_LIMIT;
  const where = placed === undefined ? "this checkout" : "the checkouts read";

  const sweeps = [...book.sweeps.values()]
    .toSorted((a, b) => recordNumber(b.id) - recordNumber(a.id))
    .slice(0, 5);

  const said = text([
    found.length === 0
      ? `No ${status === "all" ? "" : `${status} `}Vulnerabilities match in ${where}.`
      : `${found.length} ${status === "all" ? "" : `${status} `}Vulnerabilities${placed === undefined ? "" : ` in ${where}`}, highest severity first:`,
    ...listing(found, limit, (v) => placed?.bookOf(v)?.handle ?? null),
    ...bookRows(placed?.books ?? []),
    ...(sweeps.length === 0
      ? [`No Sweep has run in ${where}.`]
      : [`Sweeps, newest first (${book.sweeps.size}):`, ...sweeps.map(sweepLine)]),
    'Next: Open one with vulnerabilities { id: "V-1" }, or a Sweep with { sweep: "S-1" }.',
  ]);

  const row = (v: Vulnerability) => {
    const handle = placed?.bookOf(v)?.handle;

    return handle === undefined ? rowView(v) : { ...rowView(v), book: handle };
  };

  const fields = {
    status,
    vulnerabilities: firstEntries(rankVulnerabilities(found), limit).map(row),
    total: found.length,
    sweeps: sweeps.map(sweepView),
    sweepsTotal: book.sweeps.size,
  };

  if (placed === undefined) return withView(said, View.Listed.make(fields));

  if (placed.checkout !== "all")
    return withView(said, View.Listed.make({ ...fields, checkout: placed.checkout }));

  return withView(
    said,
    View.Listed.make({
      ...fields,
      checkout: placed.checkout,
      books: firstEntries(placed.books).map((one) => ({
        handle: one.handle,
        label: bookLabel(one),
        state: one.state,
        open: one.open,
      })),
      booksTotal: placed.books.length,
    })
  );
};

/** A record in full; `holder` names its book when it is not the caller's. */
export const recordDetail = (v: Vulnerability, holder: VulnerabilityBookSummary | undefined) =>
  withView(
    text([
      ...(holder === undefined
        ? []
        : [
            `${v.id} is in ${bookLabel(holder)}, not your checkout: from here you may record a fix or propose a dismissal on it, nothing else.`,
          ]),
      ...detail(v),
    ]),
    View.Detail.make({
      vulnerability: holder === undefined ? rowView(v) : { ...rowView(v), book: holder.handle },
      fields: detailFields(v),
    })
  );

const sweepResult = (book: VulnerabilityBook, id: SweepId, holder?: VulnerabilityBookSummary) => {
  const sweep = book.sweeps.get(id);

  return sweep === undefined
    ? undefined
    : withView(
        text([
          ...(holder === undefined ? [] : [`${id} ran in ${bookLabel(holder)}.`]),
          ...sweepDetail(sweep),
        ]),
        View.SweepDetail.make({ sweep: sweepView(sweep), fields: sweepFields(sweep) })
      );
};

const across = (tools: Tools, sessionId: SessionId) =>
  acrossBooks(tools, sessionId).pipe(Effect.mapError(failed));

/** `vulnerabilities { id }`: the caller's own record, or one of another book it may read. */
export const readRecord = (
  tools: Tools,
  sessionId: SessionId,
  own: VulnerabilityBook,
  id: VulnerabilityId
) =>
  Effect.gen(function* () {
    const mine = resolveVulnerability(own, id);

    if (mine !== undefined) return recordDetail(mine, undefined);
    const seen = yield* across(tools, sessionId);

    if (seen === null) return yield* notHere(id);
    const v = resolveVulnerability(seen.book, id);

    return v === undefined
      ? yield* unknownRecord(seen, id)
      : recordDetail(v, foreign(own, seen, v));
  });

/** `vulnerabilities { sweep }`, across books as a read by record id is. */
export const readSweep = (
  tools: Tools,
  sessionId: SessionId,
  own: VulnerabilityBook,
  id: SweepId
) =>
  Effect.gen(function* () {
    const mine = sweepResult(own, id);

    if (mine !== undefined) return mine;
    const seen = yield* across(tools, sessionId);

    if (seen === null) return yield* notHere(id);

    return sweepResult(seen.book, id, sweepBookOf(seen, id)) ?? (yield* unknownSweep(seen, id));
  });

/** A record's home when it is not one of the caller's own books. */
const foreign = (own: VulnerabilityBook, seen: SeenBooks, v: Vulnerability) => {
  const home = homeOf(seen, v.id);

  return home === undefined || ownBooks(own)(home.key) ? undefined : home;
};

/** `vulnerabilities { checkout }`: one book, or every book, as the caller may read them. */
export const readChecked = (
  tools: Tools,
  sessionId: SessionId,
  own: VulnerabilityBook,
  input: Query & { readonly checkout: string }
) =>
  Effect.gen(function* () {
    const seen = yield* tools.bookIn(sessionId, ALL).pipe(Effect.mapError(failed));
    const checkout = yield* checkoutNamed(seen, input.checkout);

    const selected = Predicate.isTagged(checkout, "All")
      ? seen
      : yield* tools.bookIn(sessionId, checkout).pipe(Effect.mapError(failed));

    if (input.id !== undefined) {
      const v = resolveVulnerability(selected.book, input.id);

      return v === undefined
        ? yield* unknownRecord(seen, input.id)
        : recordDetail(v, foreign(own, seen, v));
    }

    if (input.sweep !== undefined)
      return (
        sweepResult(selected.book, input.sweep, sweepBookOf(seen, input.sweep)) ??
        (yield* unknownSweep(seen, input.sweep))
      );

    return overview(selected.book, input, {
      checkout: input.checkout,
      bookOf: (v) => foreign(own, seen, v),
      books: visibleBooks(seen).filter((book) => book.records > 0),
    });
  });

/** A fix or a proposal on another book's record; anything else there is refused. */
export const crossBookUpdate = (
  seen: SeenBooks,
  id: VulnerabilityId,
  input: typeof UpdateInput.Type
) => {
  const holder = homeOf(seen, id);

  const others = Object.keys(input).filter(
    (key) => key !== "id" && key !== "fix" && key !== "proposeDismissal"
  );

  return others.length === 0 ? Effect.succeed(holder) : Effect.fail(otherCheckout(id, holder));
};

/** The first of `ids` the caller's own view lacks but another book it may read holds. */
export const elsewhere = (
  tools: Tools,
  sessionId: SessionId,
  ids: ReadonlyArray<VulnerabilityId>
) =>
  Effect.gen(function* () {
    const { book } = yield* tools.book(sessionId).pipe(Effect.mapError(failed));
    const missing = ids.filter((id) => resolveVulnerability(book, id) === undefined);

    if (missing.length === 0) return null;
    // A confined session is answered by the decider, from its own view alone.
    const seen = yield* across(tools, sessionId);
    const id = missing.find((one) => resolveVulnerability(seen?.book ?? book, one) !== undefined);

    return seen === null || id === undefined ? null : { seen, id, holder: homeOf(seen, id) };
  });

/** `vulnerability_record { known }` on another book's record: credit stays in its own book. */
export const knownElsewhere = (tools: Tools, sessionId: SessionId, known: VulnerabilityId) =>
  Effect.flatMap(elsewhere(tools, sessionId, [known]), (away) =>
    away === null ? Effect.void : Effect.fail(otherCheckout(away.id, away.holder))
  );

/** `sweep_finish { noLongerFinds }` naming another book's record: a Sweep confirms its own. */
export const finishedElsewhere = (
  tools: Tools,
  sessionId: SessionId,
  ids: ReadonlyArray<VulnerabilityId>
) =>
  Effect.flatMap(elsewhere(tools, sessionId, ids), (away) =>
    away === null
      ? Effect.void
      : Effect.fail(
          rejection(
            "E-UNKNOWN",
            `${away.id} is not in this checkout; it is in ${away.holder === undefined ? "another checkout" : bookLabel(away.holder)}`,
            `Leave ${away.id} out of noLongerFinds: a Sweep confirms only its own checkout's records. A Sweep run in that checkout, or by the Loop whose library holds it, can.`
          )
        )
  );
