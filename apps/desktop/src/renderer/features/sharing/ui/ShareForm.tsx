/**
 * The share sheet signed in (Paper SS3): the sharing account, the person by GitHub handle, the
 * role, the expiry and what sharing allows, then who has access and the share log.
 */
import type { HarnessKind, SessionId, ShareRole } from "@polaris/protocol";
import {
  Button,
  DialogTitle,
  Input,
  ChatIcon,
  DotIcon,
  LockIcon,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@polaris/ui";
import {
  askAgain,
  askAnswer,
  askFor,
  askOf,
  type AskState,
  askStart,
  isAsking,
} from "@polaris/view-state";
import { Option } from "effect";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { PolarisAccountView } from "../../../../shared/accountsContract.ts";
import type { ShareView } from "../../../../shared/sharingContract.ts";
import { useNow } from "../../../shell/useNow.ts";
import { polaris } from "../../bridge.ts";
import { usePlanLimits } from "../../harness/index.ts";
import { useSession } from "../../session/hooks.ts";
import {
  bareLogin,
  DEFAULT_EXPIRY_DAYS,
  EXPIRY_DAYS,
  type ExpiryDays,
  expiresAtFor,
  expiryNote,
  isLogin,
  shareRefusal,
} from "../model/copy.ts";
import { harnessLogin, loginWarning, roleStatement } from "../model/login.ts";
import { useApp } from "../../../shell/hooks.ts";
import type { HostView, IpcError, Result } from "../../../../shared/api.ts";
import { Access } from "./Access.tsx";
import {
  closeSheet,
  dismissRefusal,
  failureOf,
  sendInvite,
  sheetKey,
  useInvite,
} from "./shareActions.ts";
import { formOf } from "./sheetView.ts";

export interface ShareFormProps {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly workspaceId: string;
  readonly title: string;
  /** Signed-in Polaris accounts; at least one. */
  readonly accounts: ReadonlyArray<PolarisAccountView>;
  /** Accounts the Account Server signed out, so the one shown can say it went. */
  readonly signedOut: ReadonlyArray<PolarisAccountView>;
  /** `hostKey/workspaceId` to the Account each Workspace is shared as. */
  readonly workspaces: Readonly<Record<string, string>>;
  readonly onClose: () => void;
}

/** The Workspace's sharing Account when it is signed in, else the first. */
export const defaultAccount = (
  accounts: ReadonlyArray<PolarisAccountView>,
  workspaces: Readonly<Record<string, string>>,
  hostKey: string,
  workspaceId: string
): PolarisAccountView | undefined => {
  const chosen = workspaces[`${hostKey}/${workspaceId}`];

  return accounts.find((a) => a.id === chosen) ?? accounts[0];
};

const AccountSwitch = ({
  accounts,
  value,
  onChange,
}: {
  readonly accounts: ReadonlyArray<PolarisAccountView>;
  /** Undefined once the account shown signed out: the switch asks for another. */
  readonly value: PolarisAccountView | undefined;
  readonly onChange: (id: string) => void;
}) => {
  const label = (a: PolarisAccountView) => `@${a.login} · ${a.serverLabel}`;

  if (accounts.length === 1 && value !== undefined)
    return <span className="text-caption text-text-default">{label(value)}</span>;

  return (
    <Select value={value?.id ?? ""} onValueChange={onChange}>
      <SelectTrigger aria-label="Sharing account" className="h-6 gap-1.5 px-2">
        <span className="text-caption text-text-default">
          <SelectValue placeholder="Choose an account" />
        </span>
      </SelectTrigger>
      <SelectContent>
        {accounts.map((a) => (
          <SelectItem key={a.id} value={a.id}>
            {label(a)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

/** Paper SS3's neutral "i": a circle and a mark, in the text colour. */
const InfoGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="mt-0.5 shrink-0">
    <circle cx="7" cy="7" r="5.8" fill="none" stroke="currentColor" strokeWidth="1.1" />
    <path d="M7 4v3.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    <circle cx="7" cy="9.8" r=".7" fill="currentColor" />
  </svg>
);

const Statements = ({
  who,
  role,
  harness,
  warning,
}: {
  readonly who: string;
  readonly role: ShareRole;
  readonly harness: HarnessKind;
  readonly warning: string | null;
}) => (
  <div className="flex flex-col gap-2.5 px-5 py-4">
    <ul className="text-body text-text-default flex flex-col gap-2">
      <li className="flex gap-2.5">
        <DotIcon size={14} className="text-text-subtle mt-0.5 shrink-0" />
        {who} will see everything in this session, including command output.
      </li>
      <li className="flex gap-2.5" data-testid="share-role-statement">
        <ChatIcon size={14} className="text-text-subtle mt-0.5 shrink-0" />
        {roleStatement(role, who, harness)}
      </li>
      <li className="flex gap-2.5">
        <LockIcon size={14} className="text-text-subtle mt-0.5 shrink-0" />
        Terminals, editing files and managing who has access stay yours.
      </li>
    </ul>
    {warning === null ? null : (
      <p
        className="bg-well text-body text-text-default flex gap-2.5 rounded-[10px] px-3 py-2.5"
        data-testid="share-login-warning"
      >
        <InfoGlyph />
        {warning}
      </p>
    )}
  </div>
);

/** The session's Harness and what its login is on this Host, for a Contributor's statements. */
const useLogin = (hostKey: string, sessionId: SessionId) => {
  const harness = useSession(hostKey, sessionId).session?.harness ?? "claude";
  const limits = usePlanLimits(hostKey);

  return { harness, login: harnessLogin(limits, harness) };
};

type SharesState = AskState<SharesInput, ReadonlyArray<ShareView>, IpcError>;

interface SharesInput {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

/** Who has access: one read per sheet, again after a change or Try again (14-7). */
const useShares = (hostKey: string, sessionId: SessionId) => {
  const input = useMemo<SharesInput>(() => ({ hostKey, sessionId }), [hostKey, sessionId]);
  const [state, setState] = useState<SharesState>(() => askStart(input));
  const current = askFor(state, input);
  const asking = isAsking(current, input);
  const { ask } = current;
  const connection = useApp((s) => s.hosts.find((h) => h.key === hostKey)?.status.state);

  useEffect(() => {
    if (!asking) return undefined;
    let live = true;

    // A reply counts only for its own input and try (`askAnswer`).
    const land = (result: Result<ReadonlyArray<ShareView>>) =>
      live && setState((s) => askAnswer(askFor(s, ask.input), ask, result));

    void polaris()
      .request("sharing.list", ask.input)
      .then(land, (cause) =>
        land({ ok: false, error: { code: "Unknown", message: String(cause) } })
      );

    return () => {
      live = false;
    };
  }, [ask, asking]);

  const reload = useCallback(() => setState((s) => askAgain(askFor(s, input))), [input]);
  const view = askOf(state, input, connection, { isEmpty: (rows) => rows.length === 0 });

  return { view, reload };
};

/** The account shown signed out: say so, and share as no other until one is chosen. */
const AccountGone = ({ login }: { readonly login: string | null }) => (
  <p className="text-caption text-failed-text" role="alert" data-testid="share-account-gone">
    {login === null ? "This account" : `@${login}`} signed out. Choose another account to share as.
  </p>
);

/** A Host before `shares.setRole` changes a role by revoking and sharing again. */
const canSetRole = (host: HostView | undefined) =>
  host?.status.capabilities.includes("shares.set-role") ?? false;

export const ShareForm = (props: ShareFormProps) => {
  const { hostKey, sessionId, accounts, onClose } = props;
  const fallback = defaultAccount(accounts, props.workspaces, hostKey, props.workspaceId);
  const [accountId, setAccountId] = useState(fallback?.id ?? "");
  // No fallback: an account that signs out leaves the sheet without one until another is chosen.
  const account = accounts.find((a) => a.id === accountId);
  const [login, setLogin] = useState("");
  const [role, setRole] = useState<ShareRole>("contributor");
  const [days, setDays] = useState<ExpiryDays>(DEFAULT_EXPIRY_DAYS);
  const key = sheetKey(hostKey, sessionId);
  const invite = useInvite(key);
  const { view: shares, reload } = useShares(hostKey, sessionId);
  const setsRole = useApp((s) => canSetRole(s.hosts.find((h) => h.key === hostKey)));
  const { harness, login: harnessLoginKind } = useLogin(hostKey, sessionId);
  const now = useNow();

  // Closing the sheet drops its invite: a late reply then lands nowhere.
  useEffect(() => () => closeSheet(hostKey, sessionId), [hostKey, sessionId]);

  const form = formOf({
    account: account === undefined ? "gone" : "shown",
    handle: isLogin(login),
    invite: invite.value,
  });

  const who = isLogin(login) ? `@${bareLogin(login)}` : "They";
  const failure = failureOf(invite);

  const refusal =
    form.refused && failure !== null && account !== undefined
      ? shareRefusal(failure, login, account.serverLabel)
      : null;

  const share = async () => {
    if (!form.canSend || account === undefined) return;

    const answer = await sendInvite({
      hostKey,
      sessionId,
      workspaceId: props.workspaceId,
      title: props.title,
      accountId: account.id,
      login: bareLogin(login),
      role,
      expiresAt: expiresAtFor(days, Date.now()),
    });

    // The field was held while the invite was out, so it still shows the person invited.
    if (Option.exists(answer, (a) => a.ok)) {
      setLogin("");
      reload();
    }
  };

  return (
    <div className="flex min-h-0 flex-col overflow-y-auto">
      <div className="flex flex-col gap-3 px-5 pt-5 pb-4">
        <DialogTitle className="truncate pr-8">Share {props.title || "this session"}</DialogTitle>
        <div className="text-caption text-text-subtle flex items-center gap-2">
          Sharing as
          <AccountSwitch accounts={accounts} value={account} onChange={setAccountId} />
        </div>
        {account === undefined ? (
          <AccountGone login={props.signedOut.find((a) => a.id === accountId)?.login ?? null} />
        ) : null}
        <Input
          autoFocus
          aria-label="GitHub handle"
          placeholder="GitHub handle, like @octocat"
          value={login}
          readOnly={form.locked}
          onChange={(event) => {
            if (form.locked) return;
            setLogin(event.target.value);
            dismissRefusal(key);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") void share();
          }}
          className="h-8"
        />
        {refusal === null ? null : (
          <p className="text-caption text-failed-text" role="alert" data-testid="share-refusal">
            {refusal}
          </p>
        )}
      </div>
      <div className="border-hairline grid grid-cols-[72px_1fr] items-center gap-x-3 gap-y-3 border-t px-5 py-4">
        <span className="text-body text-text-subtle">Role</span>
        <div className="flex flex-col items-start gap-1">
          <SegmentedControl<ShareRole>
            aria-label="Role"
            variant="fill"
            pill
            value={role}
            onValueChange={setRole}
            options={[
              { value: "contributor", label: "Contributor" },
              { value: "commenter", label: "Commenter" },
            ]}
          />
        </div>
        <span className="text-body text-text-subtle">Expires</span>
        <div className="flex items-center gap-3">
          <Select
            value={String(days)}
            onValueChange={(v) =>
              setDays(EXPIRY_DAYS.find((d) => String(d) === v) ?? DEFAULT_EXPIRY_DAYS)
            }
          >
            <SelectTrigger aria-label="Expires" className="h-7 w-auto gap-1.5 px-2.5">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {EXPIRY_DAYS.map((d) => (
                <SelectItem key={d} value={String(d)}>
                  {d === 1 ? "In 1 day" : `In ${d} days`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-caption text-text-subtle">{expiryNote(days, now)}</span>
        </div>
      </div>
      <div className="border-hairline border-t">
        <Statements
          who={who}
          role={role}
          harness={harness}
          warning={loginWarning(role, harnessLoginKind, harness)}
        />
      </div>
      <div className="border-hairline flex items-center gap-1.5 border-t px-5 py-3">
        <span className="text-caption text-text-subtle flex-1">
          You can revoke this at any time.
        </span>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!form.canSend}
          data-testid="share-submit"
          onClick={() => void share()}
        >
          {isLogin(login) ? `Share with ${who}` : "Share"}
        </Button>
      </div>
      <Access
        hostKey={hostKey}
        setsRole={setsRole}
        shares={shares}
        onChanged={reload}
        onRetry={reload}
      />
    </div>
  );
};
