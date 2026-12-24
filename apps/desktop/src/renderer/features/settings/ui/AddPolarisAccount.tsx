/**
 * Add account (Paper SS5): Polaris Cloud preselected, "Use your own server" with its URL, then
 * "Sign in with GitHub" in the system browser, or a code typed on any signed-in browser.
 */
import { POLARIS_CLOUD_ACCOUNTS_URL } from "@polaris/protocol";
import { ArrowUpRightIcon, Badge, Button, cn, CopyButton, Input, SettingsCard } from "@polaris/ui";
import { useState } from "react";
import type {
  AccountSignInView,
  PolarisAccountsView,
} from "../../../../shared/accountsContract.ts";
import { sensitive } from "../../../../shared/inspectionView.ts";
import { useNow } from "../../../shell/useNow.ts";
import { polaris } from "../../bridge.ts";
import { codeExpiry } from "../model/polarisAccounts.ts";
import {
  AccountLine,
  accountLineOf,
  type AddAccountPhase,
  flowOf,
  flowRunning,
  sendAddAccount,
} from "./addAccount.ts";

const CLOUD_HOST = new URL(POLARIS_CLOUD_ACCOUNTS_URL).host;

const Radio = ({ checked }: { readonly checked: boolean }) => (
  <span
    aria-hidden
    className={cn(
      "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
      checked ? "border-text-strong" : "border-text-subtle/60"
    )}
  >
    {checked ? <span className="bg-text-strong size-2 rounded-full" /> : null}
  </span>
);

const Choice = ({
  checked,
  disabled,
  onSelect,
  title,
  badge,
  children,
}: {
  readonly checked: boolean;
  /** A sign-in runs on the server chosen: the choice is fixed until it ends. */
  readonly disabled: boolean;
  readonly onSelect: () => void;
  readonly title: string;
  readonly badge?: string;
  readonly children: React.ReactNode;
}) => (
  <div
    role="radio"
    aria-checked={checked}
    aria-disabled={disabled}
    tabIndex={disabled ? -1 : 0}
    onClick={disabled ? undefined : onSelect}
    onKeyDown={(event) => {
      if (!disabled && (event.key === " " || event.key === "Enter")) {
        event.preventDefault();
        onSelect();
      }
    }}
    className="px-panel focus-visible:ring-focus flex cursor-default items-start gap-3 py-[calc(var(--spacing-gap)+4px)] outline-none focus-visible:ring-2"
  >
    <Radio checked={checked} />
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex items-center gap-2">
        <span className="text-body text-text-default">{title}</span>
        {badge === undefined ? null : <Badge className="h-[18px] text-[11px]">{badge}</Badge>}
      </span>
      {children}
    </span>
  </div>
);

const DeviceCode = ({
  flow,
}: {
  readonly flow: Extract<AccountSignInView, { kind: "device" }>;
}) => {
  const now = useNow(1000);

  return (
    <div className="border-hairline bg-surface-sunken flex flex-col gap-2 border-t px-[calc(var(--spacing-panel)+4px)] py-[calc(var(--spacing-panel)+2px)]">
      <p className="text-caption text-text-subtle">
        Open the sign-in page on any browser signed in to GitHub, and check it shows this code.
      </p>
      <div className="flex flex-wrap items-center gap-4">
        <span
          {...sensitive}
          data-testid="polaris-account-code"
          className="text-text-strong flex-1 font-mono text-[28px] leading-[34px] font-medium tracking-[0.06em] select-all"
        >
          {flow.userCode}
        </span>
        <CopyButton variant="button" label="Copy code" text={flow.userCode} />
        <Button
          variant="primary"
          disabled={flow.failure !== null}
          onClick={() =>
            void polaris().request("shell.openExternal", { url: flow.verificationUri })
          }
        >
          Open the sign-in page
          <ArrowUpRightIcon size={12} />
        </Button>
      </div>
      <p className="text-caption text-text-subtle tabular" role="status">
        {flow.failure ?? `Waiting for the browser · ${codeExpiry(flow.expiresAt, now)}`}
      </p>
    </div>
  );
};

const OWN_SERVER =
  "For a team that runs its own account server. Invites reach only people on the same server.";

/** Where the line goes: the own-server note inside its choice, the rest once under the group. */
const placed = (line: AccountLine) =>
  AccountLine.$match(line, {
    None: () => ({ inside: null, below: null }),
    OwnServer: () => ({ inside: OWN_SERVER, below: null }),
    Waiting: () => ({
      inside: null,
      below: "Waiting for GitHub in your browser. Come back here when it says you're signed in.",
    }),
    Failed: ({ message }) => ({ inside: null, below: `Couldn't sign in: ${message}` }),
  });

/**
 * The card's server: the user's choice, until the feed shows a sign-in run or fail on one. Then it
 * is that sign-in's, so what is shown and what a retry uses are where it ran (V-345).
 */
const useServerChoice = ({ signIn, failure }: PolarisAccountsView) => {
  const [own, setOwn] = useState(false);
  const [address, setAddress] = useState("");
  const [followed, setFollowed] = useState<string | null>(null);
  const server = signIn?.server ?? failure?.server ?? null;
  const attempt = server === null ? null : `${signIn === null ? "failed" : "running"} ${server}`;

  if (attempt !== followed) {
    setFollowed(attempt);

    if (server !== null) setOwn(server !== POLARIS_CLOUD_ACCOUNTS_URL);

    if (server !== null && server !== POLARIS_CLOUD_ACCOUNTS_URL) setAddress(server);
  }

  return { own, address, setOwn, setAddress };
};

export const AddPolarisAccount = ({
  view,
  phase,
}: {
  readonly view: PolarisAccountsView;
  readonly phase: AddAccountPhase;
}) => {
  const { own, address, setOwn, setAddress } = useServerChoice(view);
  // Why Main refused the last start, until the next one; the feed's own failure comes first.
  const [refused, setRefused] = useState<string | null>(null);
  const locked = flowRunning(phase);
  const server = own ? address.trim() : undefined;
  const ready = !own || address.trim() !== "";

  // A code that failed may be replaced; a sign-in still running may only be cancelled.
  const canStart =
    phase === "choosing" ||
    (phase === "signingIn" && view.signIn?.kind === "device" && view.signIn.failure !== null);

  const line = accountLineOf({
    own,
    signIn: view.signIn?.kind ?? null,
    failure: view.failure?.message ?? refused,
  });

  const shown = placed(line);

  const cancel = () => {
    const running = locked;

    sendAddAccount({ type: "cancel" });
    void polaris()
      .request("accounts.signIn.cancel", {})
      .then((result) => {
        if (running && !result.ok) sendAddAccount({ type: "cancelRefused" });
      });
  };

  const start = (method: "accounts.signIn.start" | "accounts.signIn.device") => {
    if (phase === "signingIn") sendAddAccount({ type: "start", from: flowOf(view.signIn) });
    setRefused(null);
    void polaris()
      .request(method, server === undefined ? {} : { server })
      .then((result) => {
        if (result.ok) return;

        setRefused(result.error.message);
        sendAddAccount({ type: "startRefused" });
      });
  };

  return (
    <SettingsCard
      title="Add account"
      aside="Account server"
      data-testid="add-polaris-account"
      action={
        <span className="flex items-center gap-2">
          <Button variant="ghost" size="xs" disabled={phase === "cancelling"} onClick={cancel}>
            Cancel
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!ready || !canStart}
            onClick={() => start("accounts.signIn.device")}
          >
            Use a code instead
          </Button>
          <Button
            size="xs"
            disabled={!ready || !canStart}
            onClick={() => start("accounts.signIn.start")}
          >
            Sign in with GitHub
          </Button>
        </span>
      }
    >
      <div
        role="radiogroup"
        aria-label="Account server"
        className="rounded-card bg-surface-sunken divide-hairline flex flex-col divide-y overflow-clip"
      >
        <Choice
          checked={!own}
          disabled={locked}
          onSelect={() => setOwn(false)}
          title="Polaris Cloud"
          badge="Default"
        >
          <span className="text-caption text-text-subtle font-mono">https://{CLOUD_HOST}</span>
        </Choice>
        <Choice
          checked={own}
          disabled={locked}
          onSelect={() => setOwn(true)}
          title="Use your own server"
        >
          {shown.inside === null ? null : (
            <span className="text-caption text-text-subtle">{shown.inside}</span>
          )}
          {own ? (
            <Input
              aria-label="Account server URL"
              placeholder="https://auth.example.com"
              value={address}
              disabled={locked}
              autoFocus
              onChange={(event) => setAddress(event.target.value)}
              className="mt-1.5 h-7 max-w-[360px] font-mono text-[12px]"
            />
          ) : null}
        </Choice>
        {view.signIn?.kind === "device" ? <DeviceCode flow={view.signIn} /> : null}
      </div>
      {shown.below === null ? null : (
        <p className="text-caption text-text-subtle px-1 pt-2" role="status">
          {shown.below}
        </p>
      )}
    </SettingsCard>
  );
};
