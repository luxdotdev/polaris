/**
 * The Web App access route on a host page (ENG-1704): read when shown and again while it
 * connects; turning it on fails inline (a missing passkey marks the Account in the menu), turning
 * it off toasts. Its machine keeps the last answer by Host, so an offline host says what it had.
 */
import { Option } from "effect";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Result } from "../../../../shared/api.ts";
import {
  APPROVAL_CANCELLED,
  PASSKEY_REQUIRED,
  type WebAppAccessView,
  type WebAppAccountView,
} from "../../../../shared/webAppAccessContract.ts";
import { usePolarisAccounts } from "../../accounts/index.ts";
import { polaris } from "../../bridge.ts";
import { showFailure } from "../../session/dispatch.ts";
import { useApp, useInApp } from "../../../shell/hooks.ts";
import { actsOn, enrolsOf, hostAccessOf } from "../../devices/model.ts";
import { userAccess, useUserAccess } from "../../userAccess/store.ts";
import { switchReady, wantsRead, webAppAccessRoutes } from "./machine.ts";
import { type Approval, accountSettingsUrl, bindable, phaseOf } from "./model.ts";
import { codeOf, recoveryApprovals, recoveryViewOf, refusalLine } from "./recovery.ts";
import { createStatusReads } from "./status.ts";
import { WebAppAccessRow } from "./WebAppAccessRow.tsx";

export const WEB_APP_ACCESS_CAPABILITY = "web-app-access";

const connectingPollMs = 2_000;

/** A Host whose route this app has read: its row stays, as last seen, while it is away. */
export const seenWebAppAccess = (hostKey: string) =>
  webAppAccessRoutes.get(hostKey).context.view !== null;

const attemptOf = (hostKey: string) => webAppAccessRoutes.get(hostKey).context.attempt;

const hostReads = createStatusReads();

const read = (hostKey: string, type: "read" | "poll" = "read") => {
  const { handled, snapshot } = webAppAccessRoutes.step(hostKey, { type });

  if (!handled) return;
  const { attempt } = snapshot.context;

  hostReads.read(hostKey, (result) =>
    webAppAccessRoutes.send(
      hostKey,
      result.ok
        ? { type: "answered", attempt, view: result.value }
        : { type: "readFailed", attempt, message: result.error.message }
    )
  );
};

const failedTurnOn = (
  hostKey: string,
  attempt: number,
  error: { readonly code: string; readonly message: string }
) =>
  webAppAccessRoutes.send(hostKey, {
    type: "turnOnFailed",
    attempt,
    failure: { message: error.message, passkey: error.code === PASSKEY_REQUIRED },
  });

const settleTurnOn = (hostKey: string, attempt: number, result: Result<WebAppAccessView>) => {
  if (result.ok) webAppAccessRoutes.send(hostKey, { type: "changed", attempt, view: result.value });
  // A cancel already moved the attempt on; its refusal has nothing to say.
  else if (result.error.code !== APPROVAL_CANCELLED) failedTurnOn(hostKey, attempt, result.error);
};

const openExternal = (url: string) => void polaris().request("shell.openExternal", { url });

/** Account Settings approves this exact registration; the same attempt waits for it. */
const awaitApproval = (hostKey: string, attempt: number, approval: Approval) => {
  if (!webAppAccessRoutes.send(hostKey, { type: "approve", attempt, approval })) return;
  openExternal(approval.url);

  void polaris()
    .request("webAppAccess.finishEnable", { hostKey })
    .then((result) => settleTurnOn(hostKey, attempt, result));
};

const turnOn = (hostKey: string) => {
  const accountId = webAppAccessRoutes.get(hostKey).context.chosenId;

  if (accountId === null || !webAppAccessRoutes.send(hostKey, { type: "turnOn" })) return;
  const attempt = attemptOf(hostKey);

  void polaris()
    .request("webAppAccess.enable", { hostKey, accountId })
    .then((result) => {
      if (!result.ok) return failedTurnOn(hostKey, attempt, result.error);
      const step = result.value;

      if (step.kind === "on")
        return webAppAccessRoutes.send(hostKey, { type: "changed", attempt, view: step.view });
      awaitApproval(hostKey, attempt, step);
    });
};

const cancelApproval = (hostKey: string) => {
  if (!webAppAccessRoutes.send(hostKey, { type: "cancel" })) return;
  void polaris().request("webAppAccess.cancelEnable", { hostKey });
};

const turnOff = (hostKey: string, binding: WebAppAccountView | null) => {
  if (!webAppAccessRoutes.send(hostKey, { type: "turnOff", binding })) return;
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

export const useWebAppAccess = (
  hostKey: string,
  online: boolean,
  pollMs = connectingPollMs,
  enrols = true,
  epoch = 0
) => {
  const snapshot = useSyncExternalStore(webAppAccessRoutes.subscribe, () =>
    webAppAccessRoutes.get(hostKey)
  );

  const { view, confirmed, readFailure, failure, chosenId, needsPasskey, approval } =
    snapshot.context;

  const accounts = usePolarisAccounts();
  const access = useUserAccess(hostKey);
  const recovery = useRecovery(hostKey);

  useLayoutEffect(() => {
    if (!online) return undefined;
    read(hostKey);

    return () => {
      hostReads.leave(hostKey);
      webAppAccessRoutes.send(hostKey, { type: "leave" });
    };
  }, [hostKey, online, epoch]);

  // A switch that settled while the page was away leaves the route unconfirmed: read it again.
  const reread = online && wantsRead(snapshot);

  useEffect(() => {
    if (reread && wantsRead(webAppAccessRoutes.get(hostKey))) read(hostKey);
  }, [reread, hostKey]);

  const idle = snapshot.value === "idle";

  // A binding the Account Server forgot isn't retried by the Host: nothing to poll for.
  const connecting =
    online &&
    idle &&
    confirmed &&
    view?.state === "on" &&
    !view.connected &&
    view.bindingGone !== true;

  useEffect(() => {
    if (!connecting) return undefined;
    const timer = setTimeout(() => read(hostKey, "poll"), pollMs);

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
    approval,
    failure,
  });

  const chosen = bindable(accounts).find((a) => a.id === chosenId) ?? null;

  return {
    phase,
    accounts: bindable(accounts),
    needsPasskey,
    busy: !switchReady(snapshot),
    onSwitch: (next: boolean) => {
      if (!actsOn(hostAccessOf(enrols, userAccess.getState()[hostKey]))) return;

      if (next) turnOn(hostKey);
      else turnOff(hostKey, view?.account ?? null);
    },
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
    onOpenApproval: () => {
      if (approval !== null) openExternal(approval.url);
    },
    onCancelApproval: () => cancelApproval(hostKey),
    recovery,
  };
};

/** The recovery form on this Host: what is typed stays per mount, the approval by Host. */
const useRecovery = (hostKey: string) => {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");

  const action = useSyncExternalStore(recoveryApprovals.subscribe, () =>
    recoveryApprovals.get(hostKey)
  );

  const error = Option.getOrNull(action.context.error);

  const view = recoveryViewOf({
    open,
    typed,
    action: action.value,
    refusal: error === null ? null : refusalLine(error.message),
  });

  return {
    view,
    typed,
    onOpen: () => {
      recoveryApprovals.reset(hostKey);
      setTyped("");
      setOpen(true);
    },
    onType: setTyped,
    onCancel: () => {
      recoveryApprovals.reset(hostKey);
      setOpen(false);
    },
    onApprove: () => {
      const code = codeOf(typed);

      void recoveryApprovals
        .run(hostKey, () => polaris().request("webAppAccess.approveRecovery", { hostKey, code }))
        .then((settled) => {
          if (Option.getOrNull(settled)?.ok === true) {
            setTyped("");
            setOpen(false);
          }
        });
    },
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
  epoch,
}: WebAppAccessProps & { readonly enrols: boolean; readonly epoch?: number }) => (
  <WebAppAccessRow
    hostLabel={hostLabel}
    {...useWebAppAccess(hostKey, online, pollMs, enrols, epoch)}
  />
);

const InApp = (props: WebAppAccessProps) => {
  const status = useApp((s) => s.hosts.find((h) => h.key === props.hostKey)?.status);

  return (
    <Row
      {...props}
      epoch={status?.epoch ?? 0}
      enrols={status?.state !== "connected" || enrolsOf(status.capabilities)}
    />
  );
};

/** Mounted alone (a preview, a test) there is no roster: its Host is taken to enrol desktop apps. */
export const WebAppAccess = (props: WebAppAccessProps) =>
  useInApp() ? <InApp {...props} /> : <Row {...props} enrols />;

/** Tests share this store. */
export const resetWebAppAccess = () => {
  hostReads.clear();
  webAppAccessRoutes.clear();
  recoveryApprovals.clear();
};
