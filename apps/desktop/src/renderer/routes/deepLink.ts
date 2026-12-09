/**
 * OS links wait briefly for a connected Host, then navigate or prepare a docs draft. Each link's
 * target and its copy come from the registry of places (ADR 0141).
 */
import type { DeepLink } from "../../shared/deepLink.ts";
import {
  NO_PLACE_FOR_LINK,
  PLACES,
  type PlaceRegistry,
  placeForDeepLink,
} from "../features/mission-control/places/index.ts";
import { type AppStore, hostKeyOf } from "../store/store.ts";
import type { ShellActions } from "./navigation.ts";

export const DEEP_LINK_WAIT_MS = 15_000;

export interface DeepLinkActions extends Pick<ShellActions, "selectSession" | "selectWorkspace"> {
  readonly docsHost: () => string | null;
  readonly openDocs: (slug: string, hostKey: string, isCurrent: () => boolean) => void;
  readonly message: (text: string) => void;
}

let cancelPending: (() => void) | null = null;

let generation = 0;

const hostFor = (link: DeepLink, app: AppStore, actions: DeepLinkActions) => {
  const hosts = app.getState().hosts.filter((h) => h.status.state === "connected");

  if (link.target !== "docs") return hostKeyOf(hosts, link.hostId);
  const current = actions.docsHost();

  return (
    hosts.find((h) => h.key === current)?.key ??
    hosts.find((h) => h.kind === "local")?.key ??
    hosts[0]?.key ??
    null
  );
};

type Opener<T extends DeepLink["target"]> = (
  link: Extract<DeepLink, { readonly target: T }>,
  hostKey: string,
  actions: DeepLinkActions,
  revision: number
) => void;

type DeepLinkOpeners = { readonly [T in DeepLink["target"]]: Opener<T> };

/** How each deep-link place opens; the registry's test checks every place has one. */
export const DEEP_LINK_OPENERS: DeepLinkOpeners = {
  docs: (link, hostKey, actions, revision) =>
    actions.openDocs(link.slug, hostKey, () => generation === revision),
  session: (link, hostKey, actions) =>
    actions.selectSession({ hostKey, sessionId: link.sessionId }),
  workspace: (link, hostKey, actions) =>
    actions.selectWorkspace({ hostKey, workspaceId: link.workspaceId }),
};

const open = (link: DeepLink, hostKey: string, actions: DeepLinkActions, revision: number) => {
  // SAFETY: the opener is indexed by this link's own target, so its link type matches.
  (DEEP_LINK_OPENERS[link.target] as Opener<DeepLink["target"]>)(link, hostKey, actions, revision);
};

/** A later link replaces one still waiting for its Host or home Workspace. */
export const onDeepLinkEvent = (
  link: DeepLink,
  app: AppStore,
  actions: DeepLinkActions,
  waitMs = DEEP_LINK_WAIT_MS,
  registry: PlaceRegistry = PLACES
) => {
  cancelPending?.();
  cancelPending = null;
  const revision = ++generation;
  const place = placeForDeepLink(registry, link);

  if (place === null) {
    actions.message(NO_PLACE_FOR_LINK);

    return;
  }

  const known = hostFor(link, app, actions);

  if (known !== null) {
    open(link, known, actions, revision);

    return;
  }

  const stop = () => {
    unsubscribe();
    clearTimeout(timer);
    cancelPending = null;
  };

  const unsubscribe = app.subscribe(() => {
    const hostKey = hostFor(link, app, actions);

    if (hostKey === null) return;
    stop();
    open(link, hostKey, actions, revision);
  });

  const timer = setTimeout(() => {
    stop();
    actions.message(place.unreachable ?? "Connect the host to open this link");
  }, waitMs);

  cancelPending = stop;
};
