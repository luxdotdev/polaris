/**
 * "Approve a passkey recovery" under a bound Host's Web App access (ENG-1713): closed, the code
 * form naming the Account it approves for, approving, then approved or the Host's refusal.
 */
import { Input, SettingsButton } from "@polaris/ui";
import { useId } from "react";
import type { WebAppAccountView } from "../../../../shared/webAppAccessContract.ts";
import {
  approvedLine,
  approveLabel,
  RECOVERY_INTRO,
  recoveryConsequence,
  type RecoveryView,
} from "./recovery.ts";

export interface RecoveryApprovalProps {
  readonly account: WebAppAccountView;
  readonly view: RecoveryView;
  readonly typed: string;
  readonly onOpen: () => void;
  readonly onType: (typed: string) => void;
  readonly onCancel: () => void;
  readonly onApprove: () => void;
}

const CAPTION = "text-caption text-text-subtle break-words";

const Form = (props: RecoveryApprovalProps & { readonly busy: boolean }) => {
  const { account, view, typed, busy } = props;
  const consequence = useId();
  const ready = view.kind === "entering" && view.ready;

  return (
    <form
      className="flex flex-col gap-1.5"
      aria-label="Approve a passkey recovery"
      onSubmit={(event) => {
        event.preventDefault();

        if (ready) props.onApprove();
      }}
    >
      <span className="text-body text-text-default">Approve a passkey recovery</span>
      <span className={CAPTION}>{RECOVERY_INTRO}</span>
      <Input
        aria-label="Recovery code"
        aria-describedby={consequence}
        placeholder="ABCDE 12345"
        value={typed}
        disabled={busy}
        autoFocus
        autoComplete="off"
        spellCheck={false}
        maxLength={16}
        onChange={(event) => props.onType(event.target.value)}
        className="h-7 max-w-[200px] font-mono text-[12px] tracking-wider uppercase"
      />
      <span className={CAPTION} id={consequence}>
        {recoveryConsequence(account)}
      </span>
      {view.kind === "entering" && view.refusal !== null ? (
        <span className="text-caption text-failed-text break-words" role="alert">
          {view.refusal}
        </span>
      ) : null}
      <div className="flex gap-2 pt-1">
        <SettingsButton type="submit" variant="danger" disabled={!ready || busy} aria-busy={busy}>
          {busy ? "Approving…" : approveLabel(account)}
        </SettingsButton>
        <SettingsButton variant="ghost" disabled={busy} onClick={props.onCancel}>
          Cancel
        </SettingsButton>
      </div>
    </form>
  );
};

export const RecoveryApproval = (props: RecoveryApprovalProps) => {
  const { account, view } = props;

  return (
    <div
      className="bg-well border-hairline mt-gap px-row-x py-gap flex flex-col gap-1.5 rounded-[10px] border"
      data-testid="web-app-recovery"
    >
      {view.kind === "closed" ? (
        <>
          {view.approved ? (
            <span className={CAPTION} role="status">
              {approvedLine(account)}
            </span>
          ) : null}
          <SettingsButton variant="ghost" className="self-start" onClick={props.onOpen}>
            Approve a passkey recovery…
          </SettingsButton>
        </>
      ) : (
        <Form {...props} busy={view.kind === "approving"} />
      )}
    </div>
  );
};
