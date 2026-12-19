/**
 * What Requests' panel and sidebar lists show (08-2, ADR 0145): one view each over the feed, the
 * open Request and the Host's Connection State, so the panel and the sidebar never disagree.
 */
import type { ConnectionState, RequestsSnapshot } from "@polaris/protocol";
import { awayOf as awayFrom, type AwayState } from "@polaris/view-state";
import { Data } from "effect";
import type { Loaded } from "../../data/hooks.tsx";

export type Away = AwayState;

/** What the checkout's watch has said, as the panel tells it apart. */
export type SnapshotKind = "loading" | "failed" | "no-files" | "no-requests" | "requests";

export const snapshotKindOf = (snapshot: Loaded<RequestsSnapshot>): SnapshotKind => {
  if (snapshot.status !== "ready") return snapshot.status;

  if (snapshot.value.files.length === 0) return "no-files";

  return snapshot.value.files.some((f) => f.requests.length > 0) ? "requests" : "no-requests";
};

/** A Host not known yet is not away here: the panel waits on its feed instead. */
const awayOf = (state: ConnectionState | undefined): Away | null => awayFrom(state, "connected");

export type RequestsPanel = Data.TaggedEnum<{
  HostAway: { readonly state: Away };
  Reading: Record<never, never>;
  Failed: Record<never, never>;
  EmptyCheckout: Record<never, never>;
  /** `.http` files, but none holds a Request Polaris can read. */
  NoRequests: Record<never, never>;
  NoneOpen: Record<never, never>;
  Workbench: { readonly canSend: boolean };
}>;

export const RequestsPanel = Data.taggedEnum<RequestsPanel>();

export interface PanelInput {
  readonly snapshot: SnapshotKind;
  readonly host: ConnectionState | undefined;
  readonly open: boolean;
}

/** Away wins over the feed, except over Requests already read: those stay pickable. */
export const requestsPanelOf = ({ snapshot, host, open }: PanelInput): RequestsPanel => {
  const away = awayOf(host);

  if (open) return RequestsPanel.Workbench({ canSend: away === null });

  if (snapshot === "requests") return RequestsPanel.NoneOpen();

  if (away !== null) return RequestsPanel.HostAway({ state: away });

  switch (snapshot) {
    case "loading":
      return RequestsPanel.Reading();
    case "failed":
      return RequestsPanel.Failed();
    case "no-files":
      return RequestsPanel.EmptyCheckout();
    case "no-requests":
      return RequestsPanel.NoRequests();
  }
};

export type SidebarList = Data.TaggedEnum<{
  Reading: Record<never, never>;
  /** Nothing was read and the Host is away: what's missing waits for it. */
  Away: { readonly state: Away };
  Failed: Record<never, never>;
  Empty: Record<never, never>;
  NoMatch: Record<never, never>;
  List: Record<never, never>;
}>;

export const SidebarList = Data.taggedEnum<SidebarList>();

export interface ListInput {
  readonly status: Loaded<unknown>["status"];
  /** Of a ready list: none at all, none the filter keeps, or some. */
  readonly items: "none" | "no-match" | "some";
  readonly host: ConnectionState | undefined;
}

/** A sidebar list (the Requests tab or the send log): a ready list shows, even while away. */
export const sidebarListOf = ({ status, items, host }: ListInput): SidebarList => {
  const away = awayOf(host);

  if (status !== "ready" && away !== null) return SidebarList.Away({ state: away });

  if (status === "loading") return SidebarList.Reading();

  if (status === "failed") return SidebarList.Failed();

  if (items === "none") return SidebarList.Empty();

  return items === "no-match" ? SidebarList.NoMatch() : SidebarList.List();
};
