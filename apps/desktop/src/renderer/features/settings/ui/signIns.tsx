/**
 * The sign-in terminals a Settings page has open (13-5), one rule for Harnesses and Reviewer: a
 * click opens one for its Harness on its Host, it stays with its output until Close, and nothing
 * else opens, closes or re-runs it. Page state on purpose: leaving the page closes them all.
 */
import { SettingsWell } from "@polaris/ui";
import { useReducer } from "react";
import { slots } from "../../../app/slots.tsx";

/** A harness that needs signing in on a host, and the command that does it. */
export interface SignIn {
  readonly harness: string;
  readonly name: string;
  readonly hostKey: string;
  readonly hostLabel: string;
  readonly argv: ReadonlyArray<string>;
}

export type SignInEvent =
  | { readonly type: "open"; readonly signIn: SignIn }
  | { readonly type: "close"; readonly key: string };

export const signInKey = (s: Pick<SignIn, "harness" | "hostKey">) => `${s.harness}@${s.hostKey}`;

/** Opening one already open keeps it, its run and its output; another Host's stays open. */
export const signIns = (open: ReadonlyArray<SignIn>, event: SignInEvent): ReadonlyArray<SignIn> => {
  if (event.type === "close") return open.filter((s) => signInKey(s) !== event.key);

  return open.some((s) => signInKey(s) === signInKey(event.signIn))
    ? open
    : [...open, event.signIn];
};

export const useSignIns = () => useReducer(signIns, []);

/** One open sign-in: its exit and its Close both probe the Host again; only Close closes it. */
export const SignInTerminal = ({
  signIn,
  refresh,
  onClose,
}: {
  readonly signIn: SignIn;
  readonly refresh: (hostKey: string) => void;
  readonly onClose: () => void;
}) => (
  <SettingsWell rows={false} aria-label={`Sign in to ${signIn.name} on ${signIn.hostLabel}`}>
    <slots.HarnessTerminal
      hostKey={signIn.hostKey}
      argv={signIn.argv}
      onExit={() => refresh(signIn.hostKey)}
      onClose={() => {
        onClose();
        refresh(signIn.hostKey);
      }}
    />
  </SettingsWell>
);
