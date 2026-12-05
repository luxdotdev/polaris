/**
 * The Remote agents route on a host page (ENG-1187): read when shown and again while it
 * connects; turning it on fails inline, everything else toasts. The last answer outlives a
 * disconnect, so an offline host still says what it had.
 */
import { DEFAULT_REMOTE_AGENT_GRANT } from "@polaris/protocol";
import { useCallback, useEffect, useState } from "react";
import type { RemoteAgentsView } from "../../../../shared/remoteAgentsContract.ts";
import { usePolarisAccounts } from "../../accounts/index.ts";
import { polaris } from "../../bridge.ts";
import { useUserAccess } from "../../userAccess/store.ts";
import { call, useNow } from "../hooks.tsx";
import { phaseOf, routeAccount } from "./model.ts";
import { type Choice, RemoteAgentsRow } from "./RemoteAgentsRow.tsx";

/** The last route each host answered, for the row while it is offline. */
const lastSeen = new Map<string, RemoteAgentsView>();

/** Whether this host answered with a route in this run of the app. */
export const seenRemoteAgents = (hostKey: string) => lastSeen.has(hostKey);

const connectingPollMs = 2_000;

const DEFAULT_CHOICE: Choice = { grant: DEFAULT_REMOTE_AGENT_GRANT, permissionMode: null };

const useRouteView = (hostKey: string, online: boolean) => {
  const [view, setView] = useState<RemoteAgentsView | null>(lastSeen.get(hostKey) ?? null);

  const keep = useCallback(
    (next: RemoteAgentsView | null) => {
      if (next === null) return;
      lastSeen.set(hostKey, next);
      setView(next);
    },
    [hostKey]
  );

  const read = useCallback(
    (isActive: () => boolean) =>
      polaris()
        .request("remoteAgents.status", { hostKey })
        .then((result) => {
          if (isActive() && result.ok) keep(result.value);
        }),
    [hostKey, keep]
  );

  useEffect(() => {
    if (!online) return;
    let active = true;
    void read(() => active);

    return () => {
      active = false;
    };
  }, [online, read]);

  const connecting = online && view?.state === "on" && !view.connected;

  useEffect(() => {
    if (!connecting) return;
    let active = true;
    const timer = setInterval(() => void read(() => active), connectingPollMs);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [connecting, read]);

  return { view, keep };
};

export const useRemoteAgents = (hostKey: string, online: boolean) => {
  const { view, keep } = useRouteView(hostKey, online);
  const accounts = usePolarisAccounts();
  const access = useUserAccess(hostKey);
  const [draft, setDraft] = useState<Choice>(DEFAULT_CHOICE);
  const [busy, setBusy] = useState(false);
  const [turningOn, setTurningOn] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const on = view?.state === "on";
  const choice: Choice = on ? { grant: view.grant, permissionMode: view.permissionMode } : draft;

  const turnOn = async () => {
    const account = routeAccount(accounts);

    if (account === null) return;
    setTurningOn(true);
    setFailure(null);

    const result = await polaris().request("remoteAgents.enable", {
      hostKey,
      accountId: account.id,
      ...draft,
    });

    setTurningOn(false);

    if (result.ok) keep(result.value);
    else setFailure(result.error.message);
  };

  const run = async (work: () => Promise<RemoteAgentsView | null>) => {
    setBusy(true);

    try {
      keep(await work());
    } finally {
      setBusy(false);
    }
  };

  const phase = phaseOf({
    online,
    userAccess: access === undefined || access.standing === "held",
    view,
    accounts,
    turningOn,
    failure,
  });

  return {
    phase,
    choice,
    busy: busy || turningOn,
    now: useNow(on),
    onSwitch: (next: boolean) =>
      void (next ? turnOn() : run(() => call("remoteAgents.disable", { hostKey }))),
    onChoice: (next: Choice) => {
      if (!on) return setDraft(next);
      void run(() => call("remoteAgents.setGrant", { hostKey, ...next }));
    },
    onSignIn: () => void polaris().request("accounts.signIn.start", {}),
    onRevoke: (agentId: string) =>
      void run(() => call("remoteAgents.revoke", { hostKey, agentId })),
  };
};

export const RemoteAgents = ({
  hostKey,
  online,
}: {
  readonly hostKey: string;
  readonly online: boolean;
}) => <RemoteAgentsRow {...useRemoteAgents(hostKey, online)} />;
