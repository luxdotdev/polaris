/**
 * The host page's Web App access route (Paper "Web App" D1): the flow line, "Web App access ·
 * for app.polaris.lux.dev" over its mono state, the switch, and the Polaris account well whose
 * menu binds the Host to one Account.
 */
import {
  cn,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
  SettingsButton,
  Switch,
} from "@polaris/ui";
import { useId } from "react";
import type { PolarisAccountView } from "../../../../shared/accountsContract.ts";
import { type Flow, FlowLine } from "../../machines/page/FlowLine.tsx";
import {
  accountCaption,
  accountDetail,
  accountTitle,
  choosable,
  noteOf,
  type Phase,
  stateLine,
  switchable,
  triggerText,
} from "./model.ts";
import { recoveryAccount } from "./recovery.ts";
import { RecoveryApproval, type RecoveryApprovalProps } from "./RecoveryApproval.tsx";

export interface WebAppAccessRowProps {
  readonly hostLabel: string;
  readonly phase: Phase;
  /** The Accounts signed in here, for the bind menu. */
  readonly accounts: ReadonlyArray<PolarisAccountView>;
  /** Account ids the Account Server refused for want of a passkey. */
  readonly needsPasskey: ReadonlyArray<string>;
  readonly busy: boolean;
  readonly onSwitch: (on: boolean) => void;
  readonly onChoose: (accountId: string) => void;
  readonly onAddAccount: () => void;
  /** Opens the chosen Account's Account Settings; null while none is chosen. */
  readonly onAccountSettings: (() => void) | null;
  readonly onRetry: () => void;
  /** Opens Account Settings again where the binding waits for its passkey approval. */
  readonly onOpenApproval: () => void;
  /** Stops waiting for the binding's passkey approval; nothing is bound. */
  readonly onCancelApproval: () => void;
  /** The recovery form, shown only on a bound Host this app has user access to. */
  readonly recovery: Omit<RecoveryApprovalProps, "account"> | null;
}

const ADD = "add";

/** The menu's value for a bound Account not signed in here: no item, but the trigger names it. */
const BOUND = "bound";

const CAPTION = "text-caption text-text-subtle break-words";

const flowOf = (phase: Phase): Flow => {
  if (phase.kind === "turning-on" || phase.kind === "approving") return "connecting";

  if (phase.kind !== "on" || phase.view.bindingGone === true) return "off";

  return phase.view.connected ? "live" : "connecting";
};

/** Which Account the menu shows as picked. */
const selectedOf = (phase: Phase): string | undefined => {
  if (phase.kind === "on") return phase.view.accountId ?? undefined;

  if (phase.kind === "off") return phase.chosen?.id;

  if (phase.kind === "offline") return phase.was?.accountId ?? undefined;

  return phase.kind === "turning-on" || phase.kind === "approving" ? phase.account?.id : undefined;
};

const AccountMenu = ({
  hostLabel,
  phase,
  accounts,
  needsPasskey,
  busy,
  onChoose,
  onAddAccount,
}: Pick<
  WebAppAccessRowProps,
  "hostLabel" | "phase" | "accounts" | "needsPasskey" | "busy" | "onChoose" | "onAddAccount"
>) => {
  const text = triggerText(phase);

  return (
    <Select
      value={selectedOf(phase) ?? (text === null ? "" : BOUND)}
      disabled={!choosable(phase, busy)}
      onValueChange={(value) => (value === ADD ? onAddAccount() : onChoose(value))}
    >
      <SelectTrigger aria-label="Polaris account" className="w-full">
        <SelectValue placeholder="Choose an account">{text}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end">
        <SelectGroup>
          <SelectLabel>Bind {hostLabel} to</SelectLabel>
          {accounts.map((account) => {
            const passkey = needsPasskey.includes(account.id);

            return (
              <SelectItem
                key={account.id}
                value={account.id}
                className={cn(passkey && "opacity-60")}
              >
                <span className="flex flex-col">
                  <span>{accountTitle(account)}</span>
                  <span className="text-caption text-text-subtle">
                    {accountDetail(account, passkey)}
                  </span>
                </span>
              </SelectItem>
            );
          })}
        </SelectGroup>
        <SelectSeparator />
        <SelectItem value={ADD}>Add Polaris account…</SelectItem>
      </SelectContent>
    </Select>
  );
};

/** The well under the row at card width: what binding means, then the menu (D1, stacked). */
const AccountWell = (props: WebAppAccessRowProps) => (
  <div
    className="bg-well border-hairline mt-gap gap-gap px-row-x py-gap flex flex-col rounded-[10px] border"
    data-testid="web-app-account"
  >
    <div className="flex min-w-0 flex-col">
      <span className="text-body text-text-default">Polaris account</span>
      <span className={CAPTION}>{accountCaption(props.hostLabel)}</span>
    </div>
    <AccountMenu {...props} />
  </div>
);

const offlineWas = (phase: Phase) => phase.kind === "offline" && phase.was?.state === "on";

const roleOf = (phase: Phase) => {
  if (phase.kind === "off") return "alert";

  return phase.kind === "approving" || (phase.kind === "on" && phase.view.bindingGone === true)
    ? "status"
    : undefined;
};

const ApprovalActions = ({ onOpenApproval, onCancelApproval }: WebAppAccessRowProps) => (
  <div className="flex gap-2">
    <SettingsButton variant="ghost" className="h-6 px-2" onClick={onOpenApproval}>
      Open Account Settings again
    </SettingsButton>
    <SettingsButton variant="ghost" className="h-6 px-2" onClick={onCancelApproval}>
      Cancel
    </SettingsButton>
  </div>
);

const RowNotes = (props: WebAppAccessRowProps) => {
  const { phase, onRetry, onAccountSettings, onAddAccount } = props;
  const note = noteOf(phase);
  const passkey = phase.kind === "off" && phase.failure?.passkey === true;

  if (note === null && phase.kind !== "signed-out" && phase.kind !== "failed") return null;

  return (
    <div className="pt-gap flex flex-col items-start gap-1.5">
      {note === null ? null : (
        <span className={CAPTION} role={roleOf(phase)}>
          {note}
        </span>
      )}
      {phase.kind === "approving" ? <ApprovalActions {...props} /> : null}
      {passkey && onAccountSettings !== null ? (
        <SettingsButton variant="ghost" className="h-6 px-2" onClick={onAccountSettings}>
          Open Account Settings
        </SettingsButton>
      ) : null}
      {phase.kind === "signed-out" && !phase.signingIn ? (
        <SettingsButton variant="ghost" className="h-6 px-2" onClick={onAddAccount}>
          Sign in to Polaris Cloud
        </SettingsButton>
      ) : null}
      {phase.kind === "failed" ? (
        <SettingsButton variant="ghost" className="h-6 px-2" onClick={onRetry}>
          Retry
        </SettingsButton>
      ) : null}
    </div>
  );
};

export const WebAppAccessRow = (props: WebAppAccessRowProps) => {
  const { phase, busy, onSwitch } = props;
  const line = stateLine(phase);
  const description = useId();

  const well =
    phase.kind === "on" ||
    phase.kind === "off" ||
    phase.kind === "turning-on" ||
    phase.kind === "approving" ||
    offlineWas(phase);

  const recoveryFor = recoveryAccount(phase);

  return (
    <div className="flex flex-col px-4 py-3.5" data-testid="web-app-access">
      <div className="flex items-center gap-2.5">
        <FlowLine flow={flowOf(phase)} via="relay" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-body text-text-default">
            Web App access · for app.polaris.lux.dev
          </span>
          <span
            className="text-text-subtle truncate font-mono text-[10px] leading-[14px] uppercase"
            id={description}
            title={line}
          >
            {line}
          </span>
        </div>
        <Switch
          aria-label="Web App access"
          aria-describedby={description}
          checked={
            phase.kind === "on" ||
            phase.kind === "turning-on" ||
            phase.kind === "approving" ||
            offlineWas(phase)
          }
          disabled={!switchable(phase, busy)}
          onCheckedChange={onSwitch}
        />
      </div>
      {well ? <AccountWell {...props} /> : null}
      <RowNotes {...props} />
      {recoveryFor !== null && props.recovery !== null ? (
        <RecoveryApproval account={recoveryFor} {...props.recovery} />
      ) : null}
    </div>
  );
};
