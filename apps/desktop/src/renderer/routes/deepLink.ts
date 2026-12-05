/** OS links wait briefly for a connected Host, then navigate or prepare a docs draft. */
import type { DeepLink } from "../../shared/deepLink.ts";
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

const open = (link: DeepLink, hostKey: string, actions: DeepLinkActions, revision: number) => {
  if (link.target === "docs") {
    actions.openDocs(link.slug, hostKey, () => generation === revision);
  } else if (link.target === "session") {
    actions.selectSession({ hostKey, sessionId: link.sessionId });
  } else actions.selectWorkspace({ hostKey, workspaceId: link.workspaceId });
};

/** A later link replaces one still waiting for its Host or home Workspace. */
export const onDeepLinkEvent = (
  link: DeepLink,
  app: AppStore,
  actions: DeepLinkActions,
  waitMs = DEEP_LINK_WAIT_MS
) => {
  cancelPending?.();
  cancelPending = null;
  const revision = ++generation;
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
    actions.message(
      link.target === "docs"
        ? "Connect a host to ask about the docs"
        : "Connect the host to open this link"
    );
  }, waitMs);

  cancelPending = stop;
};
