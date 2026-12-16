/**
 * A fake `/v1` Account Settings API for tests and the preview, with synthetic people and
 * machines only (Rowan Vale, Mac Studio, build-box, Raspberry Pi 4).
 */
import { Option, Schema } from "effect";
import type { Account } from "./model.ts";
import type { Authenticator } from "./ceremony.ts";
import { type CredentialParts, toBase64url } from "./webauthn.ts";

const keyFrom = (hex: string) =>
  toBase64url(
    Uint8Array.from({ length: 32 }, (_, i) =>
      Number.parseInt(hex.slice((i * 2) % hex.length, ((i * 2) % hex.length) + 2), 16)
    )
  );

const ago = (now: Date, minutes: number) =>
  new Date(now.getTime() - minutes * 60_000).toISOString();

const at = (now: Date, month: number, day: number, hour = 10) =>
  new Date(Date.UTC(now.getUTCFullYear(), month - 1, day, hour, 0)).toISOString();

/** The account the mockups show: four devices, three bound hosts, four sign-ins. */
export const fullAccount = (now: Date): Account => ({
  personId: "person-rvale",
  login: "rvale",
  name: "Rowan Vale",
  avatarUrl: null,
  hasBoundHost: true,
  passkeys: [
    {
      passkeyId: "pk-icloud",
      name: "iCloud Keychain",
      createdAt: at(now, 12, 2),
      lastUsedAt: ago(now, 30),
    },
    { passkeyId: "pk-yubikey", name: "YubiKey 5C", createdAt: at(now, 12, 4), lastUsedAt: null },
  ],
  hosts: [
    {
      hostId: "host-mac-studio",
      name: "Mac Studio",
      noiseKey: keyFrom("a3f90c7177e2"),
      daemonVersion: "0.16.0",
      registeredAt: at(now, 12, 14),
      lastSeenAt: ago(now, 1),
    },
    {
      hostId: "host-build-box",
      name: "build-box",
      noiseKey: keyFrom("5be091d40a3c"),
      daemonVersion: "0.16.0",
      registeredAt: at(now, 12, 14),
      lastSeenAt: ago(now, 2),
    },
    {
      hostId: "host-rpi",
      name: "Raspberry Pi 4",
      noiseKey: keyFrom("e71c4402b8f5"),
      daemonVersion: "0.14.2",
      registeredAt: at(now, 11, 30),
      lastSeenAt: ago(now, 5),
    },
  ],
  browsers: [
    {
      browserId: "br-safari",
      deviceName: "Safari, macOS",
      createdAt: ago(now, 20),
      lastStatementAt: ago(now, 1),
      current: true,
    },
    {
      browserId: "br-firefox",
      deviceName: "Firefox, Linux",
      createdAt: at(now, 12, 2),
      lastStatementAt: ago(now, 3 * 24 * 60),
      current: false,
    },
  ],
  signIns: [
    {
      id: "si-safari",
      kind: "browser",
      deviceName: "Safari, macOS",
      method: "passkey",
      createdAt: ago(now, 20),
      updatedAt: ago(now, 1),
      current: true,
    },
    {
      id: "si-desktop",
      kind: "desktop",
      deviceName: "Polaris Desktop App",
      method: "github",
      createdAt: at(now, 10, 3),
      updatedAt: ago(now, 2),
      current: false,
    },
    {
      id: "si-mobile",
      kind: "mobile",
      deviceName: "Polaris Mobile App",
      method: "github",
      createdAt: at(now, 10, 20),
      updatedAt: ago(now, 4),
      current: false,
    },
    {
      id: "si-firefox",
      kind: "web-app",
      deviceName: "Firefox, Linux",
      method: "passkey",
      createdAt: at(now, 12, 2),
      updatedAt: ago(now, 3 * 24 * 60),
      current: false,
    },
  ],
});

/** A new account: signed in here only, no passkey, no host. */
export const emptyAccount = (now: Date): Account => ({
  ...fullAccount(now),
  hasBoundHost: false,
  passkeys: [],
  hosts: [],
  browsers: [],
  signIns: [fullAccount(now).signIns[0]!].map((signIn) => ({
    ...signIn,
    method: "github" as const,
  })),
});

/** One passkey left on an Account with bound Hosts: it can't be removed. */
export const lonePasskeyAccount = (now: Date): Account => ({
  ...fullAccount(now),
  passkeys: fullAccount(now).passkeys.slice(0, 1),
});

/** Every passkey gone after a Host was bound: it can't add one on its own. */
export const lockedAccount = (now: Date): Account => ({
  ...fullAccount(now),
  passkeys: [],
  browsers: [],
});

export type Scenario =
  | "full"
  | "empty"
  | "lone"
  | "locked"
  | "long"
  | "failing"
  | "signed-out"
  | "loading"
  | "refusing"
  | "refusing-passkey"
  | "unbound";

/** Another browser with a device name long enough to wrap on a phone. */
export const longNameAccount = (now: Date): Account => ({
  ...fullAccount(now),
  browsers: fullAccount(now).browsers.map((browser) =>
    browser.current
      ? browser
      : { ...browser, deviceName: "Firefox Developer Edition, Linux on build-box-workstation-02" }
  ),
});

const ACCOUNTS: Partial<Record<Scenario, (now: Date) => Account>> = {
  long: longNameAccount,
  empty: emptyAccount,
  lone: lonePasskeyAccount,
  locked: lockedAccount,
  unbound: (now) => ({ ...lockedAccount(now), hosts: [] }),
};

/** WebAuthn options shaped as the server sends them; only a fake authenticator answers them. */
export const FAKE_OPTIONS = {
  challenge: "AAAA",
  user: { id: "AQID", name: "rvale", displayName: "Rowan Vale" },
  rp: { id: "auth.example", name: "Polaris" },
  pubKeyCredParams: [],
};

const Ask = Schema.Struct({
  continue: Schema.optionalKey(Schema.String),
  removePasskey: Schema.optionalKey(Schema.String),
  bindHost: Schema.optionalKey(Schema.String),
});

const readChallenge = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ challenge: Schema.String }))
);

/** The registration hash of the Host the fake has waiting for a binding approval. */
export const BIND_HASH = "b0".repeat(32);

/** The code every fake recovery shows. */
export const RECOVERY_CODE = "7F3A9C21E4";

/** What the fake says about the Host waiting at `BIND_HASH`. */
export const bindDetails = (now: Date) => ({
  hostId: "host-mini",
  name: "Mac mini",
  relayAddress: "M".repeat(22),
  relayUrl: "wss://relay.polaris.lux.dev/v1",
  deviceName: "Polaris on Rowan's MacBook Pro",
  signedInAt: ago(now, 3),
});

const readAsk = Schema.decodeUnknownOption(Schema.fromJsonString(Ask));

/** A JSON error body as the Account Server sends one. */
export const refusal = (tag: string, status: number) => Response.json({ _tag: tag }, { status });

const noContent = () => new Response(null, { status: 204 });

/**
 * A fake `/v1` for one scenario, holding its account so revokes and removals show. Passkeys
 * follow the README: another passkey or a removal needs an assertion first, and the last one
 * stays once a Host was bound.
 */
export const fakeApi = (scenario: Scenario, now = () => new Date()) => {
  let account = (ACCOUNTS[scenario] ?? fullAccount)(now());
  /** Recoveries this Account started, by challenge: approved by a Desktop App, or spent. */
  const recoveries = new Map<string, { approved: boolean; spent: boolean; expiresAt: number }>();
  let bindAnswered = false;
  const without = (path: string, prefix: string) => decodeURIComponent(path.slice(prefix.length));
  /** What the last assertion approved: one more passkey, or removing this one. */
  let asked: typeof Ask.Type | null = null;
  let approved: typeof Ask.Type | null = null;

  const live = (challenge: string) => {
    const found = recoveries.get(challenge);

    return found !== undefined && !found.spent && found.expiresAt > now().getTime()
      ? found
      : undefined;
  };

  /** README, Recovery: start, ask whether approved, then the new passkey replaces every old one. */
  const recoveryStep = (action: string, body: string): Response | undefined => {
    if (action === "recovery-start") {
      if (account.hosts.length === 0) return refusal("RecoveryUnavailable", 403);

      if (recoveries.size >= 3) return refusal("RecoveryLimit", 429);

      const challenge = `recovery-${recoveries.size + 1}`;
      const expiresAt = now().getTime() + 10 * 60_000;
      recoveries.set(challenge, { approved: false, spent: false, expiresAt });

      return Response.json({
        code: RECOVERY_CODE,
        expiresAt: new Date(expiresAt).toISOString(),
        options: { ...FAKE_OPTIONS, challenge },
      });
    }

    const challenge = Option.getOrNull(readChallenge(body))?.challenge ?? "";

    if (action === "recovery-status") {
      const found = live(challenge);

      return found === undefined
        ? refusal("InvalidRecovery", 400)
        : Response.json({ approved: found.approved });
    }

    if (action !== "recover") return undefined;
    const found = [...recoveries.entries()].find(([, r]) => r.approved && !r.spent);

    if (found === undefined || live(found[0]) === undefined)
      return refusal("InvalidRegistration", 400);

    found[1].spent = true;

    if (scenario === "refusing-passkey") return refusal("InvalidRegistration", 400);
    const passkeyId = "pk-recovered";

    account = {
      ...account,
      passkeys: [
        { passkeyId, name: "Safari, macOS", createdAt: now().toISOString(), lastUsedAt: null },
      ],
      browsers: [],
    };

    return Response.json({ passkeyId });
  };

  const bindStep = (action: string, body: string): Response | undefined => {
    if (action !== "bind-details") return undefined;
    const bindHost = Option.getOrNull(readAsk(body))?.bindHost;

    return bindHost === BIND_HASH && !bindAnswered
      ? Response.json(bindDetails(now()))
      : refusal("InvalidRegistration", 400);
  };

  const assertStep = (action: string, body: string): Response | undefined => {
    if (action === "assert-options") {
      if (account.passkeys.length === 0) return refusal("PasskeyRequired", 403);
      asked = Option.getOrElse(readAsk(body || "{}"), () => ({}));

      if (asked.bindHost !== undefined && (asked.bindHost !== BIND_HASH || bindAnswered))
        return refusal("InvalidRegistration", 400);

      return Response.json(FAKE_OPTIONS);
    }

    if (action === "assert") {
      const was = asked;
      asked = null;

      if (was === null) return refusal("InvalidRegistration", 400);

      if (was.continue !== undefined)
        return Response.json({ redirect: `https://app.example/back?from=${was.continue}` });

      if (was.bindHost !== undefined) {
        bindAnswered = true;

        return Response.json({});
      }

      approved = was;

      return Response.json({});
    }

    return undefined;
  };

  const passkeyStep = (action: string, body: string): Response | undefined => {
    const flow = assertStep(action, body) ?? recoveryStep(action, body) ?? bindStep(action, body);

    if (flow !== undefined) return flow;

    const mayAdd =
      account.passkeys.length === 0
        ? !account.hasBoundHost
        : approved !== null && approved.removePasskey === undefined;

    if (action === "register-options")
      return mayAdd ? Response.json(FAKE_OPTIONS) : refusal("PasskeyRequired", 403);

    if (action !== "register") return undefined;

    if (!mayAdd) return refusal("PasskeyRequired", 403);
    approved = null;

    const passkeyId = `pk-${account.passkeys.length + 1}`;

    const passkey = {
      passkeyId,
      name: "Safari, macOS",
      createdAt: now().toISOString(),
      lastUsedAt: null,
    };

    account = { ...account, passkeys: [...account.passkeys, passkey] };

    return Response.json({ passkeyId });
  };

  const removePasskey = (id: string) => {
    const allowed = approved?.removePasskey === id;
    approved = null;

    if (!allowed) return refusal("PasskeyRequired", 403);

    if (!account.passkeys.some((p) => p.passkeyId === id)) return refusal("PasskeyNotFound", 404);

    if (account.passkeys.length === 1 && account.hasBoundHost)
      return refusal("LastPasskeyRequired", 403);
    account = { ...account, passkeys: account.passkeys.filter((p) => p.passkeyId !== id) };

    return noContent();
  };

  const mutate = (method: string, path: string, body: string): Response | undefined => {
    if (scenario === "refusing") return refusal("Unavailable", 503);

    if (method === "POST" && path === "/v1/account/sign-ins/sign-out-others") {
      account = { ...account, signIns: account.signIns.filter((s) => s.current) };

      return noContent();
    }

    if (method === "POST" && path.startsWith("/v1/account/passkeys/"))
      return passkeyStep(without(path, "/v1/account/passkeys/"), body);

    if (method !== "DELETE") return undefined;

    if (path.startsWith("/v1/web-app/browsers/")) {
      const id = without(path, "/v1/web-app/browsers/");
      account = { ...account, browsers: account.browsers.filter((b) => b.browserId !== id) };
    } else if (path.startsWith("/v1/account/sign-ins/")) {
      const id = without(path, "/v1/account/sign-ins/");
      account = { ...account, signIns: account.signIns.filter((s) => s.id !== id) };
    } else if (path.startsWith("/v1/account/passkeys/")) {
      return removePasskey(without(path, "/v1/account/passkeys/"));
    } else return undefined;

    return noContent();
  };

  const handle = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;

    if (scenario === "signed-out") return refusal("Unauthorized", 401);

    if (request.method === "GET" && path === "/v1/account") {
      if (scenario === "failing") return refusal("Unavailable", 503);

      if (scenario === "loading") return new Promise<Response>(() => {});

      return Response.json(account);
    }

    return mutate(request.method, path, await request.text()) ?? refusal("NotFound", 404);
  };

  return Object.assign(handle, {
    /** A Desktop App approves every recovery waiting so far. */
    approveRecoveries: () => {
      for (const recovery of recoveries.values()) recovery.approved = true;
    },
    passkeys: () => account.passkeys,
  });
};

const credentialOf = (response: CredentialParts["response"]): CredentialParts => ({
  id: "cred",
  type: "public-key",
  rawId: new Uint8Array([1]).buffer,
  authenticatorAttachment: "platform",
  getClientExtensionResults: () => ({}),
  response,
});

/** An authenticator whose sheet the person completes: any options get a credential. */
export const willingAuthenticator: Authenticator = {
  create: async () =>
    credentialOf({
      clientDataJSON: new Uint8Array([1]).buffer,
      attestationObject: new Uint8Array([2]).buffer,
      getTransports: () => ["internal"],
    }),
  get: async () =>
    credentialOf({
      clientDataJSON: new Uint8Array([1]).buffer,
      authenticatorData: new Uint8Array([3]).buffer,
      signature: new Uint8Array([4]).buffer,
      userHandle: null,
    }),
};

/** An authenticator whose sheet the person dismisses. */
export const dismissedAuthenticator: Authenticator = {
  create: () => Promise.reject(new DOMException("no", "NotAllowedError")),
  get: () => Promise.reject(new DOMException("no", "NotAllowedError")),
};
