/**
 * The Web App access route on a host page (ENG-1704): read when shown and again while it
 * connects; turning it on fails inline (a missing passkey marks the Account in the menu), turning
 * it off toasts. Its machine keeps the last answer by Host, so an offline host says what it had.
 */
import { useEffect, useSyncExternalStore } from "react";
import { PASSKEY_REQUIRED } from "../../../../shared/webAppAccessContract.ts";
import { usePolarisAccounts } from "../../accounts/index.ts";
import { polaris } from "../../bridge.ts";
import { showFailure } from "../../session/dispatch.ts";
import { useApp, useInApp } from "../../../shell/hooks.ts";
import { actsOn, enrolsOf, hostAccessOf } from "../../devices/model.ts";
import { useUserAccess } from "../../userAccess/store.ts";
import { switchReady, wantsRead, webAppAccessRoutes } from "./machine.ts";
import { accountSettingsUrl, bindable, phaseOf } from "./model.ts";
import { WebAppAccessRow } from "./WebAppAccessRow.tsx";

export const WEB_APP_ACCESS_CAPABILITY = "web-app-access";

const connectingPollMs = 2_000;

/** A Host whose route this app has read: its row stays, as last seen, while it is away. */
export const seenWebAppAccess = (hostKey: string) =>
  webAppAccessRoutes.get(hostKey).context.view !== null;

const attemptOf = (hostKey: string) => webAppAccessRoutes.get(hostKey).context.attempt;

const read = (hostKey: string) => {
  if (!webAppAccessRoutes.send(hostKey, { type: "read" })) return;
  const attempt = attemptOf(hostKey);

  void polaris()
    .request("webAppAccess.status", { hostKey })
    .then((result) =>
      webAppAccessRoutes.send(
        hostKey,
        result.ok
          ? { type: "answered", attempt, view: result.value }
          : { type: "readFailed", attempt, message: result.error.message }
      )
    );
};

const turnOn = (hostKey: string) => {
  const accountId = webAppAccessRoutes.get(hostKey).context.chosenId;

  if (accountId === null || !webAppAccessRoutes.send(hostKey, { type: "turnOn" })) return;
  const attempt = attemptOf(hostKey);

  void polaris()
    .request("webAppAccess.enable", { hostKey, accountId })
    .then((result) =>
      webAppAccessRoutes.send(
        hostKey,
        result.ok
          ? { type: "changed", attempt, view: result.value }
          : {
              type: "turnOnFailed",
              attempt,
              failure: {
                message: result.error.message,
                passkey: result.error.code === PASSKEY_REQUIRED,
              },
            }
      )
    );
};

const turnOff = (hostKey: string) => {
  if (!webAppAccessRoutes.send(hostKey, { type: "turnOff" })) return;
  const attempt = attemptOf(hostKey);

  void polaris()
    .request("webAppAccess.disable", { hostKey })
    .then((result) => {
      if (!result.ok) showFailure("Couldn't turn off Web App access", result.error.message);
      webAppAccessRoutes.send(hostKey, {
        type: "changed",
        attempt,
        view: result.ok ? result.value : null,
      });
    });
};

const boundLoginOf = (hostKeys: ReadonlyArray<string>) =>
  hostKeys
    .map((h) => webAppAccessRoutes.get(h).context.view?.account?.login)
    .find((login) => login !== undefined);

/**
 * The Account a Web App browser signed in as: the one its Hosts are bound to, read again on each
 * visit and whenever `refresh` changes (a new link or connection), so a rebind shows.
 */
export const useBoundLogin = (
  hostKeys: ReadonlyArray<string>,
  refresh = ""
): string | undefined => {
  const login = useSyncExternalStore(webAppAccessRoutes.subscribe, () => boundLoginOf(hostKeys));
  const key = hostKeys.join("\u0000");

  useEffect(() => {
    for (const hostKey of key === "" ? [] : key.split("\u0000")) read(hostKey);
  }, [key, refresh]);

  return login;
};

/** Whether a Host's Daemon enrols desktop apps, from the roster. */
const useEnrols = (hostKey: string) =>
  useApp((s) => {
    const host = s.hosts.find((h) => h.key === hostKey);

    return host?.status.state === "connected" && enrolsOf(host.status.capabilities);
  });

export const useWebAppAccess = (
  hostKey: string,
  online: boolean,
  pollMs = connectingPollMs,
  enrols = true
) => {
  const snapshot = useSyncExternalStore(webAppAccessRoutes.subscribe, () =>
    webAppAccessRoutes.get(hostKey)
  );

  const { view, confirmed, readFailure, failure, chosenId, needsPasskey } = snapshot.context;
  const accounts = usePolarisAccounts();
  const access = useUserAccess(hostKey);

  useEffect(() => {
    if (!online) return undefined;
    read(hostKey);

    return () => void webAppAccessRoutes.send(hostKey, { type: "leave" });
  }, [hostKey, online]);

  // A switch that settled while the page was away leaves the route unconfirmed: read it again.
  const reread = online && wantsRead(snapshot);

  useEffect(() => {
    if (reread) read(hostKey);
  }, [reread, hostKey]);

  const idle = snapshot.value === "idle";
  const connecting = online && idle && view?.state === "on" && !view.connected;

  useEffect(() => {
    if (!connecting) return undefined;
    const timer = setTimeout(() => read(hostKey), pollMs);

    return () => clearTimeout(timer);
  }, [connecting, view, hostKey, pollMs]);

  const phase = phaseOf({
    online,
    // An enrolling Host that hasn't answered yet grants nothing; one that enrols no apps needs none.
    userAccess: actsOn(hostAccessOf(enrols, access)),
    view,
    confirmed,
    readFailure,
    accounts,
    chosenId,
    turningOn: snapshot.value === "turningOn",
    failure,
  });

  const chosen = bindable(accounts).find((a) => a.id === chosenId) ?? null;

  return {
    phase,
    accounts: bindable(accounts),
    needsPasskey,
    busy: !switchReady(snapshot),
    onSwitch: (next: boolean) => (next ? turnOn(hostKey) : turnOff(hostKey)),
    onChoose: (accountId: string) =>
      webAppAccessRoutes.send(hostKey, { type: "choose", accountId }),
    onAddAccount: () => void polaris().request("accounts.signIn.start", {}),
    onAccountSettings:
      chosen === null
        ? null
        : () =>
            void polaris().request("shell.openExternal", {
              url: accountSettingsUrl(chosen.server),
            }),
    onRetry: () => read(hostKey),
  };
};

type WebAppAccessProps = {
  readonly hostKey: string;
  readonly hostLabel: string;
  readonly online: boolean;
  readonly pollMs?: number;
};

const Row = ({
  hostKey,
  hostLabel,
  online,
  pollMs,
  enrols,
}: WebAppAccessProps & { readonly enrols: boolean }) => (
  <WebAppAccessRow hostLabel={hostLabel} {...useWebAppAccess(hostKey, online, pollMs, enrols)} />
);

const InApp = (props: WebAppAccessProps) => <Row {...props} enrols={useEnrols(props.hostKey)} />;

/** Mounted alone (a preview, a test) there is no roster: its Host is taken to enrol desktop apps. */
export const WebAppAccess = (props: WebAppAccessProps) =>
  useInApp() ? <InApp {...props} /> : <Row {...props} enrols />;

/** Tests share this store. */
export const resetWebAppAccess = () => webAppAccessRoutes.clear();
