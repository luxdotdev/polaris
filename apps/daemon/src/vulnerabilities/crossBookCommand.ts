/**
 * Cross-book write targeting, origin stamping and multi-book budget checks (ADR 0146).
 */
import {
  BOOK_REFUSALS,
  checkoutOfBook,
  DismissalProposal,
  DomainEvent,
  type EventEnvelope,
  sameBook,
  type SessionId,
  VulnerabilityBookKey,
  VulnerabilityFix,
  type VulnerabilityId,
  VulnerabilityRefused,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { CrossBookAccess, crossBookAccess } from "../constellation/sweeps/index.ts";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import { emptyBook, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import { bookKeyOfScope, crossBookWrite, holdingBooks, homeOf, selectBooks } from "./books.ts";
import {
  FINISH_OVER_BUDGET_FIX,
  overBudget,
  overBudgetUncounted,
  START_OVER_BUDGET_FIX,
} from "./listSize.ts";
import { pairBook } from "./pairBook.ts";
import { checkoutBook, type CheckoutScope, relatedSweeps, sessionCheckout } from "./scope.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { heldProjection, heldVisibility } from "./seenBooks.ts";
import type { VulnerabilityRequest } from "./service.ts";

export const scopeOfBookKey = (key: VulnerabilityBookKey): CheckoutScope =>
  VulnerabilityBookKey.match(key, {
    Workspace: () => ({}),
    Worktree: ({ worktreeId, generation, identity }) =>
      identity === null
        ? { worktreeId, checkoutGeneration: generation }
        : { worktreeId, checkoutGeneration: generation, checkoutIdentity: identity },
  });

const withFixOrigin = (
  fix: VulnerabilityFix,
  writtenFrom: VulnerabilityBookKey
): VulnerabilityFix =>
  new VulnerabilityFix({
    sessionId: fix.sessionId,
    harness: fix.harness,
    model: fix.model,
    commit: fix.commit,
    note: fix.note,
    afterSweep: fix.afterSweep,
    pairing: fix.pairing,
    writtenFrom,
    at: fix.at,
  });

const withProposalOrigin = (
  proposal: DismissalProposal,
  writtenFrom: VulnerabilityBookKey
): DismissalProposal =>
  new DismissalProposal({
    reason: proposal.reason,
    note: proposal.note,
    sessionId: proposal.sessionId,
    writtenFrom,
    at: proposal.at,
  });

/** Stamp `writtenFrom` onto fixes and dismissal proposals written from another checkout. */
export const stampWrittenFrom = (
  events: ReadonlyArray<DomainEvent>,
  writtenFrom: VulnerabilityBookKey | undefined
): ReadonlyArray<DomainEvent> => {
  if (writtenFrom === undefined) return events;

  return events.map((event) => {
    if (DomainEvent.guards.VulnerabilityUpdated(event) && event.fix !== null)
      return DomainEvent.cases.VulnerabilityUpdated.make({
        ...event,
        fix: withFixOrigin(event.fix, writtenFrom),
      });

    if (DomainEvent.guards.VulnerabilityDismissalProposed(event))
      return DomainEvent.cases.VulnerabilityDismissalProposed.make({
        ...event,
        proposal: withProposalOrigin(event.proposal, writtenFrom),
      });

    return event;
  });
};

const touchedVulnerabilityIds = (
  events: ReadonlyArray<DomainEvent>
): ReadonlyArray<VulnerabilityId> => {
  const ids = new Set<VulnerabilityId>();

  for (const event of events) {
    if (DomainEvent.guards.VulnerabilityRecorded(event)) ids.add(event.vulnerability.id);
    else if (
      DomainEvent.guards.VulnerabilityFound(event) ||
      DomainEvent.guards.VulnerabilityUpdated(event) ||
      DomainEvent.guards.VulnerabilityDismissalProposed(event) ||
      DomainEvent.guards.VulnerabilityDismissed(event) ||
      DomainEvent.guards.VulnerabilityReopened(event) ||
      DomainEvent.guards.VulnerabilityFixed(event)
    )
      ids.add(event.vulnerabilityId);
    else if (DomainEvent.guards.VulnerabilitiesMerged(event)) {
      ids.add(event.from);
      ids.add(event.into);
    }
  }

  return [...ids];
};

/** The commands the decider already bounds on the book it decided against (`bounded`). */
const boundedByDecider = (command: VulnerabilityCommand) =>
  VulnerabilityCommand.$is("StartSweep")(command) ||
  VulnerabilityCommand.$is("FinishSweep")(command) ||
  VulnerabilityCommand.$is("Record")(command) ||
  VulnerabilityCommand.$is("Update")(command) ||
  VulnerabilityCommand.$is("Import")(command);

const budgetFix = (command: VulnerabilityCommand) =>
  VulnerabilityCommand.$is("FinishSweep")(command)
    ? FINISH_OVER_BUDGET_FIX
    : VulnerabilityCommand.$is("StartSweep")(command)
      ? START_OVER_BUDGET_FIX
      : undefined;

export interface BudgetCheck {
  /** Written from another checkout: the target book was not bounded by the decider. */
  readonly crossBook: boolean;
  readonly command: VulnerabilityCommand;
  /** A pair's refusal never says how far a book went over (ADR 0129). */
  readonly paired: boolean;
}

/** Refuse a write that would push any book holding a touched record past the 8 MiB budget. */
export const checkHoldingBookBudgets = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  all: VulnerabilityBook,
  scoped: VulnerabilityBook,
  checkout: CheckoutScope,
  events: ReadonlyArray<DomainEvent>,
  at: string,
  code: string,
  { crossBook, command, paired }: BudgetCheck
): VulnerabilityRefused | null => {
  const fix = budgetFix(command);

  const over = (book: VulnerabilityBook) =>
    paired
      ? overBudgetUncounted(book, events, at, code, fix)
      : overBudget(book, events, at, code, undefined, fix);

  if (crossBook) {
    const refused = over(scoped);

    if (refused !== null) return refused;
  }

  const touched = touchedVulnerabilityIds(events);

  if (touched.length === 0) return null;
  const checked = crossBook || boundedByDecider(command) ? bookKeyOfScope(checkout) : undefined;

  for (const { key, book } of holdingBooks(model, workspaceId, all, touched)) {
    if (checked !== undefined && sameBook(key, checked)) continue;
    const refused = over(book);

    if (refused !== null) return refused;
  }

  return null;
};

export const confinedCrossBook = () =>
  new VulnerabilityRefused({
    code: BOOK_REFUSALS.confined,
    message:
      "This session is a pair of running paired Sweeps and cannot read other checkouts until the Round settles",
    fix: "Call vulnerabilities without checkout to read your own checkout's view.",
  });

const ownScopedBook = (
  model: ReadModel,
  workspaceId: WorkspaceId,
  checkout: CheckoutScope,
  sessionId: SessionId,
  all: VulnerabilityBook
) => checkoutBook(all, checkout, relatedSweeps(model, workspaceId, sessionId, checkout));

/** Resolve `VulnerabilityRequest.home` on visible rows, enforcing confinement and `crossBookWrite`. */
export const resolveHomeTarget = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  model: ReadModel,
  request: VulnerabilityRequest,
  sessionId: SessionId | null,
  all: VulnerabilityBook,
  staged: ReadonlyArray<EventEnvelope> = []
) {
  const homeId = request.home!;

  if (sessionId === null) {
    const recordHome = yield* homeOf(model, request.workspaceId, homeId);

    if (recordHome === null)
      return { checkout: {}, all, scoped: emptyBook, writtenFrom: undefined };

    const picked = yield* selectBooks(model, request.workspaceId, checkoutOfBook(recordHome));

    return {
      checkout: scopeOfBookKey(recordHome),
      all,
      scoped: picked.book,
      writtenFrom: undefined,
    };
  }

  const ownCheckout = yield* sessionCheckout(model, request.workspaceId, sessionId);
  const ownKey = bookKeyOfScope(ownCheckout);
  const access = crossBookAccess(model, sessionId);

  if (CrossBookAccess.$is("Confined")(access)) {
    const scoped = ownScopedBook(model, request.workspaceId, ownCheckout, sessionId, all);

    return {
      checkout: ownCheckout,
      all,
      scoped,
      projection: yield* heldProjection(
        store,
        model,
        request.workspaceId,
        sessionId,
        all,
        scoped,
        staged
      ),
      writtenFrom: undefined,
    };
  }

  // Resolve an agent's cross-book write on visible rows, never on unfiltered stored rows.
  const visibility = heldVisibility(
    model,
    request.workspaceId,
    all,
    access.held,
    access.heldContribution
  );

  if (visibility.sides.length === 0) {
    const recordHome = yield* homeOf(model, request.workspaceId, homeId);

    if (recordHome === null || sameBook(recordHome, ownKey))
      return {
        checkout: ownCheckout,
        all,
        scoped: ownScopedBook(model, request.workspaceId, ownCheckout, sessionId, all),
        writtenFrom: undefined,
      };

    yield* crossBookWrite(request.command);
    const picked = yield* selectBooks(model, request.workspaceId, checkoutOfBook(recordHome));

    return { checkout: scopeOfBookKey(recordHome), all, scoped: picked.book, writtenFrom: ownKey };
  }

  const seen = (book: VulnerabilityBook) =>
    pairBook(store, visibility, book, all.sweeps, request.workspaceId, model.sequence, staged);

  const visibleAll = (yield* seen(all)).book;
  const recordHome = yield* homeOf(model, request.workspaceId, homeId, visibleAll);

  // A record only a running Round holds is decided as absent: E-UNKNOWN, naming no holder.
  if (recordHome === null || sameBook(recordHome, ownKey)) {
    const scoped = ownScopedBook(model, request.workspaceId, ownCheckout, sessionId, all);

    return {
      checkout: ownCheckout,
      all,
      scoped,
      projection: yield* seen(scoped),
      writtenFrom: undefined,
    };
  }

  yield* crossBookWrite(request.command);
  const picked = yield* selectBooks(model, request.workspaceId, checkoutOfBook(recordHome));

  return {
    checkout: scopeOfBookKey(recordHome),
    all,
    scoped: picked.book,
    projection: yield* seen(picked.book),
    writtenFrom: ownKey,
  };
});
