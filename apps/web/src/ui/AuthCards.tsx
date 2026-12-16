/**
 * The Web App's sign-in and passkey screens (Paper "Web App" W1, W2): one card in the middle of
 * the ground, the Account Server named at the foot.
 */
import { Button, PixelPolarisIcon } from "@polaris/ui";
import type { ReactNode } from "react";
import type { SignInMethod, WebAccount } from "./auth.ts";
import type { OpenFailure, SignInAgain } from "./firstRun.ts";

const Frame = ({ children, foot }: { readonly children: ReactNode; readonly foot: string }) => (
  <main className="bg-ground flex min-h-full flex-col items-center px-6">
    <div className="flex w-full flex-1 items-center justify-center py-16">
      <section className="border-hairline bg-surface-raised rounded-card flex w-[420px] max-w-full flex-col border p-8">
        <PixelPolarisIcon size={32} className="text-starlight" aria-hidden />
        {children}
      </section>
    </div>
    <p className="text-micro text-text-faint pb-6 font-mono">{foot}</p>
  </main>
);

const Heading = ({ title, line }: { readonly title: string; readonly line: ReactNode }) => (
  <>
    <h1 className="text-title text-text-strong mt-6 font-medium">{title}</h1>
    <p className="text-body text-text-subtle mt-2">{line}</p>
  </>
);

const WIDE = "h-10 w-full rounded-full text-body";

const stepTone = (step: number, at: number) => {
  if (step < at) return "text-text-subtle";

  return step === at ? "text-text-strong" : "text-text-faint";
};

/** The steps under the passkey card: done, current, to come. */
const Steps = ({ at }: { readonly at: 1 | 2 | 3 }) => (
  <ol className="border-hairline text-micro mt-6 flex gap-4 border-t pt-4 font-mono tracking-[0.06em] uppercase">
    {["Signed in", "Passkey", "Your hosts"].map((label, i) => {
      const step = i + 1;

      return (
        <li
          key={label}
          aria-current={step === at ? "step" : undefined}
          className={stepTone(step, at)}
        >
          {step < at ? "✓" : step} {label}
        </li>
      );
    })}
  </ol>
);

export interface SignInCardProps {
  readonly server: string;
  readonly leaving: SignInMethod | null;
  readonly again: SignInAgain;
  readonly onSignIn: (method: SignInMethod) => void;
}

const SIGN_IN_LINE: Readonly<Record<SignInAgain, string>> = {
  first: "Your agent sessions on every host bound to your Polaris account, in this browser.",
  ended: "You were signed out. Sign in again to reach your hosts.",
  refused: "That sign-in didn't finish. Try again.",
};

export const SignInCard = ({ server, leaving, again, onSignIn }: SignInCardProps) => (
  <Frame foot={server}>
    <Heading title="Sign in to Polaris" line={SIGN_IN_LINE[again]} />
    <Button
      variant="primary"
      className={`${WIDE} mt-6`}
      disabled={leaving !== null}
      onClick={() => onSignIn("passkey")}
    >
      {leaving === "passkey" ? "Signing in…" : "Sign in with a passkey"}
    </Button>
    <Button
      variant="ghost"
      className={`${WIDE} border-hairline text-text-default mt-2.5 border`}
      disabled={leaving !== null}
      onClick={() => onSignIn("github")}
    >
      {leaving === "github" ? "Opening GitHub…" : "Continue with GitHub"}
    </Button>
    <p className="text-caption text-text-subtle mt-4 text-center">
      No account yet? Continue with GitHub to create one.
    </p>
  </Frame>
);

const hostsLine = (count: number) => {
  if (count === 0) return "the hosts you bind to your account";

  return count === 1
    ? "the host bound to your account"
    : `the ${count} hosts bound to your account`;
};

export interface PasskeyCardProps {
  readonly server: string;
  readonly account: WebAccount;
  readonly leaving: boolean;
  readonly onConfirm: () => void;
  readonly onSignOut: () => void;
}

export const PasskeyCard = ({
  server,
  account,
  leaving,
  onConfirm,
  onSignOut,
}: PasskeyCardProps) => (
  <Frame foot={`Account Server · ${server}`}>
    <Heading
      title="Open your hosts in this browser"
      line={`Signed in as @${account.handle}. Confirm with your passkey to let this browser reach ${hostsLine(account.hostCount)}. Each host is told.`}
    />
    <Button variant="primary" className={`${WIDE} mt-6`} disabled={leaving} onClick={onConfirm}>
      {leaving ? "Waiting for your passkey…" : "Confirm with passkey"}
    </Button>
    <p className="text-caption text-text-subtle mt-3 text-center">
      Not you?{" "}
      <button
        type="button"
        className="text-text-default hover:text-text-strong cursor-default"
        onClick={onSignOut}
      >
        Sign out
      </button>
    </p>
    <Steps at={2} />
  </Frame>
);

export interface SettingsStepProps {
  readonly server: string;
  readonly settingsUrl: string;
  readonly account: WebAccount;
  readonly onCheckAgain: () => void;
  readonly onSignOut: () => void;
}

/** A step finished in Account Settings, in another tab; Check again asks once more. */
const SettingsStep = ({
  server,
  settingsUrl,
  onCheckAgain,
  onSignOut,
  title,
  line,
}: SettingsStepProps & { readonly title: string; readonly line: string }) => (
  <Frame foot={`Account Server · ${server}`}>
    <Heading title={title} line={line} />
    <Button variant="primary" className={`${WIDE} mt-6`} asChild>
      <a href={settingsUrl} target="_blank" rel="noreferrer">
        Open Account Settings
      </a>
    </Button>
    <Button
      variant="ghost"
      className={`${WIDE} border-hairline text-text-default mt-2.5 border`}
      onClick={onCheckAgain}
    >
      Check again
    </Button>
    <p className="text-caption text-text-subtle mt-3 text-center">
      Not you?{" "}
      <button
        type="button"
        className="text-text-default hover:text-text-strong cursor-default"
        onClick={onSignOut}
      >
        Sign out
      </button>
    </p>
    <Steps at={2} />
  </Frame>
);

export const AddPasskeyCard = (props: SettingsStepProps) => (
  <SettingsStep
    {...props}
    title="Add a passkey first"
    line={`Signed in as @${props.account.handle}. Hosts open only for an account with a passkey. Add one in Account Settings, then come back.`}
  />
);

export const BrowserLimitCard = (props: SettingsStepProps) => (
  <SettingsStep
    {...props}
    title="Revoke a browser first"
    line={`Signed in as @${props.account.handle}. Your account already has the most browsers it can hold. Revoke one you no longer use in Account Settings, then check again.`}
  />
);

export const OpeningCard = ({ server }: { readonly server: string }) => (
  <Frame foot={server}>
    <Heading title="Opening Polaris" line="Checking this browser's sign-in…" />
  </Frame>
);

const FAILURE_COPY: Readonly<Record<OpenFailure, (server: string) => readonly [string, string]>> = {
  "other-tab": () => [
    "Polaris is open in another tab",
    "Use that tab, or close it and try again here. Your agent sessions keep running.",
  ],
  unreachable: (server) => [
    `Couldn't reach ${server}`,
    "Your hosts keep running. Try again in a moment.",
  ],
  unsupported: () => [
    "This browser can't open your hosts",
    "The Web App needs passkeys and a private key that stays in this browser. Use a current Safari, Chrome, Edge or Firefox.",
  ],
};

export const UnreachableCard = ({
  server,
  reason,
  onRetry,
}: {
  readonly server: string;
  readonly reason: OpenFailure;
  readonly onRetry: () => void;
}) => {
  const [title, line] = FAILURE_COPY[reason](server);

  return (
    <Frame foot={server}>
      <Heading title={title} line={line} />
      <Button variant="primary" className={`${WIDE} mt-6`} onClick={onRetry}>
        Try again
      </Button>
    </Frame>
  );
};
