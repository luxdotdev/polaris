/**
 * Cross-book write targeting, origin stamping and multi-book budget checks (ADR 0146).
 */
import {
  BOOK_REFUSALS,
  checkoutOfBook,
  DismissalProposal,
  DomainEvent,
  sameBook,
  type SessionId,
  VulnerabilityBookKey,
  VulnerabilityFix,
  type VulnerabilityId,
  VulnerabilityRefused,
  type WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { CrossBookAccess } from "../constellation/sweeps/index.ts";
import type { ReadModel } from "../store/model.ts";
import { emptyBook, type VulnerabilityBook } from "../store/vulnerabilities.ts";
import type { AgentView } from "./agentView.ts";
import { bookKeyOfScope, crossBookWrite, holdingBooks, homeOf, selectBooks } from "./books.ts";
import { VulnerabilityCommand } from "./commands.ts";
import {
  FINISH_OVER_BUDGET_FIX,
  overBudget,
  overBudgetUncounted,
  START_OVER_BUDGET_FIX,
} from "./listSize.ts";
import { checkoutBook, type CheckoutScope, relatedSweeps, sessionCheckout } from "./scope.ts";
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
  /** A pair's or projected caller's refusal never says how far a book went over (ADR 0129, V-372). */
  readonly paired: boolean;
  /** Projected Workspace book when a running Round hides records. */
  readonly visibleAll?: VulnerabilityBook | undefined;
  /** Projected target book when `crossBook` is true and a running Round hides records. */
  readonly visibleScoped?: VulnerabilityBook | undefined;
}

const firstHoldingOverflow = (
  books: ReadonlyArray<{ readonly key: VulnerabilityBookKey; readonly book: VulnerabilityBook }>,
  checked: VulnerabilityBookKey | undefined,
  check: (book: VulnerabilityBook) => VulnerabilityRefused | null
): VulnerabilityRefused | null => {
  for (const { key, book } of books) {
    if (checked !== undefined && sameBook(key, checked)) continue;
    const refused = check(book);

    if (refused !== null) return refused;
  }

  return null;
};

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
  { crossBook, command, paired, visibleAll, visibleScoped }: BudgetCheck
): VulnerabilityRefused | null => {
  const fix = budgetFix(command);
  const uncounted = paired || visibleAll !== undefined;

  const over = (book: VulnerabilityBook) =>
    uncounted
      ? overBudgetUncounted(book, events, at, code, fix)
      : overBudget(book, events, at, code, undefined, fix);

  if (crossBook) {
    const refused =
      visibleScoped !== undefined
        ? overBudget(scoped, events, at, code, visibleScoped, fix)
        : over(scoped);

    if (refused !== null) return refused;
  }

  const touched = touchedVulnerabilityIds(events);

  if (touched.length === 0) return null;
  const checked = crossBook || boundedByDecider(command) ? bookKeyOfScope(checkout) : undefined;

  if (visibleAll !== undefined) {
    const visibleRefused = firstHoldingOverflow(
      holdingBooks(model, workspaceId, visibleAll, touched),
      checked,
      (book) => overBudgetUncounted(book, events, at, code, fix)
    );

    if (visibleRefused !== null) return visibleRefused;
  }

  return firstHoldingOverflow(holdingBooks(model, workspaceId, all, touched), checked, over);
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
  book: VulnerabilityBook
) => checkoutBook(book, checkout, relatedSweeps(model, workspaceId, sessionId, checkout));

/** Resolve `VulnerabilityRequest.home` for a user or Daemon caller on stored rows. */
export const resolveUserHomeTarget = Effect.fnUntraced(function* (
  model: ReadModel,
  request: VulnerabilityRequest,
  all: VulnerabilityBook
) {
  const recordHome = yield* homeOf(model, request.workspaceId, request.home!);

  if (recordHome === null) return { checkout: {}, all, scoped: emptyBook, writtenFrom: undefined };

  const picked = yield* selectBooks(model, request.workspaceId, checkoutOfBook(recordHome));

  return {
    checkout: scopeOfBookKey(recordHome),
    all,
    scoped: picked.book,
    writtenFrom: undefined,
  };
});

export interface AgentHomeTarget {
  readonly checkout: CheckoutScope;
  readonly scopedStored: VulnerabilityBook;
  readonly scopedVisible: VulnerabilityBook;
  readonly writtenFrom: VulnerabilityBookKey | undefined;
  readonly recordHome: VulnerabilityBookKey | null;
}

/**
 * Resolve `VulnerabilityRequest.home` for an agent caller purely from `view.all` (never unfiltered
 * stored rows), enforcing confinement and `crossBookWrite` without replaying history again.
 */
export const resolveAgentHomeTarget = Effect.fnUntraced(function* (
  model: ReadModel,
  request: VulnerabilityRequest,
  sessionId: SessionId,
  storedAll: VulnerabilityBook,
  view: AgentView
) {
  const ownCheckout = yield* sessionCheckout(model, request.workspaceId, sessionId);
  const ownKey = bookKeyOfScope(ownCheckout);

  const ownTarget = (): AgentHomeTarget => ({
    checkout: ownCheckout,
    scopedStored: ownScopedBook(model, request.workspaceId, ownCheckout, sessionId, storedAll),
    scopedVisible: ownScopedBook(model, request.workspaceId, ownCheckout, sessionId, view.all),
    writtenFrom: undefined,
    recordHome: null,
  });

  if (CrossBookAccess.$is("Confined")(view.access)) return ownTarget();

  // Resolve an agent's cross-book write on visible rows only; a running-Round-only id is absent.
  const recordHome = yield* homeOf(model, request.workspaceId, request.home!, view.all);

  if (recordHome === null || sameBook(recordHome, ownKey)) return ownTarget();

  yield* crossBookWrite(request.command);
  const targetCheckout = checkoutOfBook(recordHome);
  const pickedStored = yield* selectBooks(model, request.workspaceId, targetCheckout, storedAll);
  const pickedVisible = yield* selectBooks(model, request.workspaceId, targetCheckout, view.all);

  return {
    checkout: scopeOfBookKey(recordHome),
    scopedStored: pickedStored.book,
    scopedVisible: pickedVisible.book,
    writtenFrom: ownKey,
    recordHome,
  };
});
