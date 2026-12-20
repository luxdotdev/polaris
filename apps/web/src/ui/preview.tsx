/**
 * Dev-only preview scenes for screenshots (`#preview/sign-in`, `/passkey`, `/add-passkey`,
 * `/browser-limit`, `/hosts`, `/no-hosts`): the real screens and the real renderer, on synthetic data.
 */
import { createHostSource } from "../bridge/index.ts";
import { createFakeCredentials } from "../fakeCredentials.ts";
import type { WebAuth, WebSession } from "./auth.ts";
import { createFakeAuth } from "./fakeAuth.ts";
import { FirstRun } from "./firstRun.ts";
import { type HostRow, HostRowStatus } from "./hostRows.ts";
import type { StartOptions } from "./start.tsx";

const ACCOUNT = { handle: "rvale", hostCount: 3 };

const session = (): WebSession => ({
  account: ACCOUNT,
  credentials: createFakeCredentials(),
  hosts: createHostSource(),
});

export const PREVIEW_ROWS: ReadonlyArray<HostRow> = [
  {
    key: "mac-studio",
    label: "Mac Studio",
    colour: "#7c93d9",
    status: HostRowStatus.Connected({ latencyMs: 38 }),
    counts: { workspaces: 4, sessions: 6, needYou: 2 },
  },
  {
    key: "build-box",
    label: "build-box",
    colour: "#a184c4",
    status: HostRowStatus.Offline({ lastSeenAt: Date.now() - 2 * 3_600_000 }),
    counts: null,
  },
  {
    key: "raspberry-pi",
    label: "Raspberry Pi 4",
    colour: "#6fae7f",
    status: HostRowStatus.UpdateHost({ daemonVersion: "0.14.2" }),
    counts: null,
  },
];

const stayAuth = (auth: WebAuth): WebAuth => ({
  ...auth,
  open: () => new Promise(() => undefined),
  signIn: () => undefined,
  stepUp: () => undefined,
});

/** The scene named in the location hash, or null outside a preview. */
export const previewOptions = (hash: string): StartOptions | null => {
  const scene = /^#preview\/([a-z-]+)$/.exec(hash)?.[1];

  if (scene === undefined) return null;
  const auth = stayAuth(createFakeAuth());

  switch (scene) {
    case "sign-in":
      return { auth, initial: FirstRun.SignIn({ leaving: null, again: "first" }) };
    case "passkey":
      return { auth, initial: FirstRun.Passkey({ account: ACCOUNT, leaving: false }) };
    case "add-passkey":
      return { auth, initial: FirstRun.AddPasskey({ account: ACCOUNT }) };
    case "browser-limit":
      return { auth, initial: FirstRun.BrowserLimit({ account: ACCOUNT }) };
    case "unsupported":
      return { auth, initial: FirstRun.Unreachable({ reason: "unsupported" }) };
    case "hosts":
      return { auth, initial: FirstRun.Open({ session: session() }), previewRows: PREVIEW_ROWS };
    case "no-hosts":
      return { auth, initial: FirstRun.Open({ session: session() }), previewRows: [] };
    default:
      return null;
  }
};
