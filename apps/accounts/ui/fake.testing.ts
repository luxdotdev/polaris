/**
 * A fake `/v1` Account Settings API for tests and the preview, with synthetic people and
 * machines only (Rowan Vale, Mac Studio, build-box, Raspberry Pi 4).
 */
import type { Account } from "./model.ts";
import { toBase64url } from "./webauthn.ts";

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

/** The account the mockups show: four devices, three bound hosts, three sign-ins. */
export const fullAccount = (now: Date): Account => ({
  personId: "person-rvale",
  login: "rvale",
  name: "Rowan Vale",
  avatarUrl: null,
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
      id: "si-macbook",
      kind: "desktop",
      deviceName: "MacBook Pro",
      method: "github",
      createdAt: at(now, 10, 3),
      updatedAt: ago(now, 2),
      current: false,
    },
    {
      id: "si-iphone",
      kind: "mobile",
      deviceName: "Rowan's iPhone",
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
  passkeys: [],
  hosts: [],
  browsers: [],
  signIns: [fullAccount(now).signIns[0]!].map((signIn) => ({
    ...signIn,
    method: "github" as const,
  })),
});

export type Scenario = "full" | "empty" | "failing" | "signed-out" | "loading" | "refusing";

/** A JSON error body as the Account Server sends one. */
export const refusal = (tag: string, status: number) => Response.json({ _tag: tag }, { status });

/** A fake `/v1` for one scenario, holding its account so revokes and removals show. */
export const fakeApi = (scenario: Scenario, now = () => new Date()) => {
  let account = scenario === "empty" ? emptyAccount(now()) : fullAccount(now());
  const without = (path: string, prefix: string) => decodeURIComponent(path.slice(prefix.length));

  const mutate = (method: string, path: string): Response | undefined => {
    if (scenario === "refusing") return refusal("Unavailable", 503);

    if (method === "POST" && path === "/v1/account/sign-ins/sign-out-others") {
      account = { ...account, signIns: account.signIns.filter((s) => s.current) };

      return new Response(null, { status: 204 });
    }

    if (method !== "DELETE") return undefined;

    if (path.startsWith("/v1/web-app/browsers/")) {
      const id = without(path, "/v1/web-app/browsers/");
      account = { ...account, browsers: account.browsers.filter((b) => b.browserId !== id) };
    } else if (path.startsWith("/v1/account/sign-ins/")) {
      const id = without(path, "/v1/account/sign-ins/");
      account = { ...account, signIns: account.signIns.filter((s) => s.id !== id) };
    } else if (path.startsWith("/v1/account/passkeys/")) {
      const id = without(path, "/v1/account/passkeys/");
      account = { ...account, passkeys: account.passkeys.filter((p) => p.passkeyId !== id) };
    } else return undefined;

    return new Response(null, { status: 204 });
  };

  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;

    if (scenario === "signed-out") return refusal("Unauthorized", 401);

    if (request.method === "GET" && path === "/v1/account") {
      if (scenario === "failing") return refusal("Unavailable", 503);

      if (scenario === "loading") return new Promise<Response>(() => {});

      return Response.json(account);
    }

    return mutate(request.method, path) ?? refusal("NotFound", 404);
  };
};
