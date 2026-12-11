/**
 * Vulnerabilities' workbench and detail-pane views (15-7, ADR 0145): resolves the feed's
 * `ResourceView` and sidebar tab into one tagged value rendered by one `Match`.
 */
import type { Vulnerability, VulnerabilityCheckout, VulnerabilityId } from "@polaris/protocol";
import { type AwayState, ResourceView } from "@polaris/view-state";
import { Data, Match, Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { type BookListing, selectedBook } from "./books.ts";
import { EMPTY_BOOK, type VulnerabilityBook } from "./feed.ts";
import type { SidebarTab } from "./store.ts";

export type VulnerabilitiesResource = ResourceView<VulnerabilityBook, IpcError>;

/** True when neither Vulnerabilities nor Sweeps have been recorded yet. */
/**
 * What the selection reads (ADR 0146): `legacy` is a Daemon without books, `all` every
 * checkout, then one book (`removed` covers a replaced one) or a Loop's library.
 */
export type BookScope = "legacy" | "all" | "workspace" | "worktree" | "removed" | "loop";

export const BOOK_SCOPES: ReadonlyArray<BookScope> = [
  "legacy",
  "all",
  "workspace",
  "worktree",
  "removed",
  "loop",
];

export const scopeOf = (
  checkout: VulnerabilityCheckout | null,
  listing: BookListing | null
): BookScope =>
  checkout === null
    ? "legacy"
    : Match.valueTags(checkout, {
        All: () => "all" as const,
        Workspace: () => "workspace" as const,
        Worktree: () =>
          (selectedBook(checkout, listing)?.state ?? "live") === "live"
            ? ("worktree" as const)
            : ("removed" as const),
        Loop: () => "loop" as const,
      });

/** One book or Loop, not the whole Workspace: its empty and failed states offer all checkouts. */
export const isNarrowed = (scope: BookScope) => scope !== "legacy" && scope !== "all";

const holdsNothing = (book: VulnerabilityBook) =>
  book.vulnerabilities.length === 0 && book.sweeps.length === 0;

/** A parted snapshot whose parts so far hold nothing: nothing is known yet (ADR 0146). */
const isWaiting = (book: VulnerabilityBook) => holdsNothing(book) && book.partsRemaining > 0;

/** Nothing recorded, and no snapshot part still to come. */
export const isBookEmpty = (book: VulnerabilityBook) =>
  holdsNothing(book) && book.partsRemaining === 0;

/** The last book known to `resource`, kept while Away or Failed so the user doesn't lose context. */
export const bookOf = (resource: VulnerabilitiesResource): VulnerabilityBook | null =>
  ResourceView.$match(resource, {
    Loading: () => null,
    Empty: () => EMPTY_BOOK,
    Ready: ({ value }) => value,
    Failed: ({ last }) => Option.getOrNull(last),
    Away: ({ last }) => Option.getOrNull(last),
  });

export type VulnerabilitiesWorkbenchView = Data.TaggedEnum<{
  Loading: Record<never, never>;
  AwayEmpty: { readonly connection: AwayState };
  FailedEmpty: { readonly error: IpcError; readonly scope: BookScope };
  /** The selected book or Loop holds nothing; the Workspace may hold records elsewhere. */
  EmptyBook: {
    readonly scope: BookScope;
    readonly away: Option.Option<AwayState>;
    readonly error: Option.Option<IpcError>;
  };
  Empty: {
    readonly away: Option.Option<AwayState>;
    readonly error: Option.Option<IpcError>;
    /** False while the Host is away: no dismiss, reopen or new sweep can reach it. */
    readonly canAct: boolean;
  };
  Tab: {
    readonly book: VulnerabilityBook;
    readonly tab: SidebarTab;
    readonly away: Option.Option<AwayState>;
    readonly error: Option.Option<IpcError>;
    readonly canAct: boolean;
  };
}>;

export const VulnerabilitiesWorkbenchView = Data.taggedEnum<VulnerabilitiesWorkbenchView>();

export interface VulnerabilitiesViewInput {
  readonly resource: VulnerabilitiesResource;
  readonly tab: SidebarTab;
  readonly scope: BookScope;
}

const emptyOf = (
  scope: BookScope,
  away: Option.Option<AwayState>,
  error: Option.Option<IpcError>
): VulnerabilitiesWorkbenchView =>
  isNarrowed(scope)
    ? VulnerabilitiesWorkbenchView.EmptyBook({ scope, away, error })
    : VulnerabilitiesWorkbenchView.Empty({ away, error, canAct: Option.isNone(away) });

const fromBook = (
  book: VulnerabilityBook,
  tab: SidebarTab,
  scope: BookScope,
  away: Option.Option<AwayState>,
  error: Option.Option<IpcError>
): VulnerabilitiesWorkbenchView =>
  isBookEmpty(book)
    ? emptyOf(scope, away, error)
    : VulnerabilitiesWorkbenchView.Tab({ book, tab, away, error, canAct: Option.isNone(away) });

export const vulnerabilitiesViewOf = ({
  resource,
  tab,
  scope,
}: VulnerabilitiesViewInput): VulnerabilitiesWorkbenchView =>
  ResourceView.$match(resource, {
    Loading: () => VulnerabilitiesWorkbenchView.Loading(),
    Empty: () => emptyOf(scope, Option.none(), Option.none()),
    Ready: ({ value }) =>
      isWaiting(value)
        ? VulnerabilitiesWorkbenchView.Loading()
        : fromBook(value, tab, scope, Option.none(), Option.none()),
    Failed: ({ error, last }) =>
      Option.isNone(last) || isWaiting(last.value)
        ? VulnerabilitiesWorkbenchView.FailedEmpty({ error, scope })
        : fromBook(last.value, tab, scope, Option.none(), Option.some(error)),
    Away: ({ connection, last }) =>
      Option.isNone(last) || isWaiting(last.value)
        ? VulnerabilitiesWorkbenchView.AwayEmpty({ connection })
        : fromBook(last.value, tab, scope, Option.some(connection), Option.none()),
  });

export interface SidebarState {
  readonly book: VulnerabilityBook | null;
  readonly recorded: boolean;
  readonly canAct: boolean;
}

/** What the sidebar displays for the current workbench view, without recomputing emptiness. */
export const sidebarOf = (view: VulnerabilitiesWorkbenchView): SidebarState =>
  VulnerabilitiesWorkbenchView.$match(view, {
    Loading: () => ({ book: null, recorded: false, canAct: false }),
    AwayEmpty: () => ({ book: null, recorded: false, canAct: false }),
    FailedEmpty: () => ({ book: null, recorded: false, canAct: false }),
    EmptyBook: ({ away }) => ({ book: EMPTY_BOOK, recorded: false, canAct: Option.isNone(away) }),
    Empty: ({ canAct }) => ({ book: EMPTY_BOOK, recorded: false, canAct }),
    Tab: ({ book, canAct }) => ({ book, recorded: true, canAct }),
  });

export type DetailPaneView = Data.TaggedEnum<{
  Missing: { readonly id: VulnerabilityId };
  Record: { readonly v: Vulnerability };
  NoMatch: Record<never, never>;
}>;

export const DetailPaneView = Data.taggedEnum<DetailPaneView>();

export const detailPaneOf = ({
  missing,
  open,
}: {
  readonly missing: VulnerabilityId | null;
  readonly open: Vulnerability | undefined;
}): DetailPaneView => {
  if (missing !== null) return DetailPaneView.Missing({ id: missing });

  if (open !== undefined) return DetailPaneView.Record({ v: open });

  return DetailPaneView.NoMatch();
};

/** Fact copy for a failed watch: the error's own fix, else a sentence; never a raw code. */
export const vulnerabilitiesErrorFact = (error: IpcError) =>
  error.fix ??
  (error.code === "Unsupported"
    ? "Update the daemon in Settings → Hosts to see this workspace’s vulnerabilities"
    : "Polaris couldn’t read this workspace’s vulnerabilities from its host. Retry to read them again.");
