/**
 * Vulnerabilities' workbench and detail-pane views (15-7, ADR 0145): resolves the feed's
 * `ResourceView` and sidebar tab into one tagged value rendered by one `Match`.
 */
import type { Vulnerability, VulnerabilityId } from "@polaris/protocol";
import { type AwayState, ResourceView } from "@polaris/view-state";
import { Data, Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { EMPTY_BOOK, type VulnerabilityBook } from "./feed.ts";
import type { SidebarTab } from "./store.ts";

export type VulnerabilitiesResource = ResourceView<VulnerabilityBook, IpcError>;

/** True when neither Vulnerabilities nor Sweeps have been recorded yet. */
export const isBookEmpty = (book: VulnerabilityBook) =>
  book.vulnerabilities.length === 0 && book.sweeps.length === 0;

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
  FailedEmpty: { readonly error: IpcError };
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
}

const fromBook = (
  book: VulnerabilityBook,
  tab: SidebarTab,
  away: Option.Option<AwayState>,
  error: Option.Option<IpcError>
): VulnerabilitiesWorkbenchView => {
  const canAct = Option.isNone(away);

  return isBookEmpty(book)
    ? VulnerabilitiesWorkbenchView.Empty({ away, error, canAct })
    : VulnerabilitiesWorkbenchView.Tab({ book, tab, away, error, canAct });
};

export const vulnerabilitiesViewOf = ({
  resource,
  tab,
}: VulnerabilitiesViewInput): VulnerabilitiesWorkbenchView =>
  ResourceView.$match(resource, {
    Loading: () => VulnerabilitiesWorkbenchView.Loading(),
    Empty: () =>
      VulnerabilitiesWorkbenchView.Empty({
        away: Option.none(),
        error: Option.none(),
        canAct: true,
      }),
    Ready: ({ value }) => fromBook(value, tab, Option.none(), Option.none()),
    Failed: ({ error, last }) =>
      Option.isNone(last)
        ? VulnerabilitiesWorkbenchView.FailedEmpty({ error })
        : fromBook(last.value, tab, Option.none(), Option.some(error)),
    Away: ({ connection, last }) =>
      Option.isNone(last)
        ? VulnerabilitiesWorkbenchView.AwayEmpty({ connection })
        : fromBook(last.value, tab, Option.some(connection), Option.none()),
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
