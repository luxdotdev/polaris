/**
 * The Remote agents route on a host page (ENG-1187): read when shown and again while it
 * connects; turning it on fails inline, everything else toasts. Its machine (`machine.ts`) keeps
 * the last answer by Host, so an offline host still says what it had (07-2).
 */
import { DEFAULT_REMOTE_AGENT_GRANT, sameRemoteAgentGrant as sameGrant } from "@polaris/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { RemoteAgentsView } from "../../../../shared/remoteAgentsContract.ts";
import { usePolarisAccounts } from "../../accounts/index.ts";
import { polaris } from "../../bridge.ts";
import { useUserAccess } from "../../userAccess/store.ts";
import { showFailure } from "../../session/dispatch.ts";
import { call, useNow } from "../hooks.tsx";
import { remoteAgentRoutes } from "./machine.ts";
import { phaseOf, routeAccount } from "./model.ts";
import { type Choice, RemoteAgentsRow } from "./RemoteAgentsRow.tsx";

/** Whether this host answered with a route in this run of the app. */
export const seenRemoteAgents = (hostKey: string) =>
  remoteAgentRoutes.get(hostKey).context.view !== null;

const connectingPollMs = 2_000;

const DEFAULT_CHOICE: Choice = { grant: DEFAULT_REMOTE_AGENT_GRANT, permissionMode: null };

const attemptOf = (hostKey: string) => remoteAgentRoutes.get(hostKey).context.attempt;

/** Reads the route for the attempt the machine just took. */
const read = (hostKey: string) => {
  if (!remoteAgentRoutes.send(hostKey, { type: "read" })) return;
  const attempt = attemptOf(hostKey);

  void polaris()
    .request("remoteAgents.status", { hostKey })
    .then((result) =>
      remoteAgentRoutes.send(
        hostKey,
        result.ok
          ? { type: "answered", attempt, view: result.value }
          : { type: "readFailed", attempt, message: result.error.message }
      )
    );
};

/** Disable, a Grant change or a revoke: a refusal toasts (through `call`). */
const change = (hostKey: string, work: () => Promise<RemoteAgentsView | null>) => {
  if (!remoteAgentRoutes.send(hostKey, { type: "change" })) return;
  const attempt = attemptOf(hostKey);

  void work().then((view) => remoteAgentRoutes.send(hostKey, { type: "changed", attempt, view }));
};

const changedElsewhere = () =>
  showFailure(
    "That didn't work",
    "The grant changed on this host since this page read it. Check it and choose again."
  );

/**
 * A Grant change, written only over the Grant the user changed (V-341): the host compares it as it
 * writes, and answers with its own when another app changed it. The read first is for a host
 * from before that, which overwrites whatever it holds.
 */
const setGrantOver = async (hostKey: string, shown: Choice, next: Choice) => {
  const held = await call("remoteAgents.status", { hostKey });

  if (held === null) return null;

  if (held.state !== "on" || !sameGrant(held, shown)) {
    changedElsewhere();

    return held;
  }

  const answered = await call("remoteAgents.setGrant", { hostKey, ...next, expected: shown });

  if (answered !== null && !(answered.state === "on" && sameGrant(answered, next)))
    changedElsewhere();

  return answered;
};

export const useRemoteAgents = (hostKey: string, online: boolean, pollMs = connectingPollMs) => {
  const snapshot = useSyncExternalStore(remoteAgentRoutes.subscribe, () =>
    remoteAgentRoutes.get(hostKey)
  );

  const { view, readFailure, failure, confirmed } = snapshot.context;

  const accounts = usePolarisAccounts();
  const access = useUserAccess(hostKey);
  const [draft, setDraft] = useState<Choice>(DEFAULT_CHOICE);

  useEffect(() => {
    if (!online) return undefined;
    read(hostKey);

    return () => void remoteAgentRoutes.send(hostKey, { type: "leave" });
  }, [hostKey, online]);

  const idle = snapshot.value === "idle";
  const connecting = online && idle && view?.state === "on" && !view.connected;

  // Each read again waits for the last to answer: a change in between drops it.
  useEffect(() => {
    if (!connecting) return undefined;

    const timer = setTimeout(() => read(hostKey), pollMs);

    return () => clearTimeout(timer);
  }, [connecting, view, hostKey, pollMs]);

  const on = view?.state === "on";
  const choice: Choice = on ? { grant: view.grant, permissionMode: view.permissionMode } : draft;

  const turnOn = () => {
    const account = routeAccount(accounts);

    if (account === null || !remoteAgentRoutes.send(hostKey, { type: "turnOn" })) return;
    const attempt = attemptOf(hostKey);

    void polaris()
      .request("remoteAgents.enable", { hostKey, accountId: account.id, ...draft })
      .then((result) =>
        remoteAgentRoutes.send(
          hostKey,
          result.ok
            ? { type: "changed", attempt, view: result.value }
            : { type: "turnOnFailed", attempt, message: result.error.message }
        )
      );
  };

  const phase = phaseOf({
    online,
    userAccess: access === undefined || access.standing === "held",
    view,
    accounts,
    turningOn: snapshot.value === "turningOn",
    readFailure,
    failure,
    confirmed,
  });

  return {
    phase,
    choice,
    // Nothing is written from a view this visit hasn't read yet (V-341).
    busy: snapshot.value === "turningOn" || snapshot.value === "changing" || (on && !confirmed),
    now: useNow(on),
    onSwitch: (next: boolean) =>
      next ? turnOn() : change(hostKey, () => call("remoteAgents.disable", { hostKey })),
    onChoice: (next: Choice) => {
      if (!on) return setDraft(next);
      change(hostKey, () => setGrantOver(hostKey, choice, next));
    },
    onSignIn: () => void polaris().request("accounts.signIn.start", {}),
    onRevoke: (agentId: string) =>
      change(hostKey, () => call("remoteAgents.revoke", { hostKey, agentId })),
    onRetry: () => read(hostKey),
  };
};

export const RemoteAgents = ({
  hostKey,
  online,
  pollMs,
}: {
  readonly hostKey: string;
  readonly online: boolean;
  readonly pollMs?: number;
}) => <RemoteAgentsRow {...useRemoteAgents(hostKey, online, pollMs)} />;

/** Tests share this store. */
export const resetRemoteAgents = () => remoteAgentRoutes.clear();
