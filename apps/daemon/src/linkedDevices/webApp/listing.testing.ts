import { Database } from "bun:sqlite";
import { generateKeyPairSync } from "node:crypto";
import {
  HostId,
  HostInfo,
  PersonId,
  SignedWebAppHostRegistration,
  WebAppAccount,
  WebAppHostRegistration,
} from "@polaris/protocol";
import { Effect, Redacted, Schema } from "effect";
import { HostSecrets, memorySecrets, SecretStorageError } from "../../secrets/index.ts";
import type { Fetch } from "../../shares/jwks.ts";
import { loadHostRelayKeys } from "../keys.ts";
import { WebAppAccess } from "./index.ts";
import { webAppStore } from "./store.ts";

const person = (login: string) =>
  new WebAppAccount({
    issuer: "https://accounts.test",
    personId: PersonId.make(login),
    login,
    name: login,
  });

const jwk = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });

const envelope = Schema.decodeSync(Schema.fromJsonString(SignedWebAppHostRegistration));

const registration = Schema.decodeSync(Schema.fromJsonString(WebAppHostRegistration));

const response = (status: number) => new Response(null, { status });

export const settle = Effect.promise(
  () =>
    new Promise<void>(function settled(resolve) {
      setImmediate(resolve);
    })
);

interface ServerState {
  relay: string;
  hostId: string;
  put: number;
  remove: number;
  failSecret: boolean;
  hold: Promise<void> | null;
}

export const listingFixture = (recovery?: Fetch) => {
  const db = new Database(":memory:");

  const state: ServerState = {
    relay: "wss://first.test",
    hostId: "host-1",
    put: 204,
    remove: 204,
    failSecret: false,
    hold: null,
  };

  const listings = new Map<string, { auth: string; relay: string; path: string }>();
  const calls: string[] = [];
  const puts: SignedWebAppHostRegistration[] = [];
  const signals: AbortSignal[] = [];
  let count = 0;

  const register = async (
    method: "POST" | "PUT",
    path: string,
    auth: string | null,
    init?: RequestInit
  ) => {
    const signed = envelope(await new Response(init?.body).text());
    const { personId, relayUrl, hostId } = registration(signed.registration);
    const current = listings.get(personId);

    if (method === "POST") {
      if (current) return response(400);
      const hostCapability = `token-${++count}`;
      listings.set(personId, {
        auth: `Capability ${hostCapability}`,
        relay: relayUrl,
        path: `${path}/${hostId}`,
      });

      return Response.json({ hostId, hostCapability });
    }

    puts.push(signed);

    if (init?.signal) signals.push(init.signal);

    if (!current || current.auth !== auth || current.path !== path) return response(401);

    if (state.put === 204) current.relay = relayUrl;

    return response(state.put);
  };

  const request: Fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("Authorization");
    const path = new URL(url).pathname;
    calls.push(`${method} ${path} ${auth}`);

    if (path === "/api/auth/jwks") return Response.json({ keys: [{ ...jwk, kid: "key" }] });

    if (recovery && path.includes("/recovery")) return recovery(url, init);

    if (method === "POST" || method === "PUT") return register(method, path, auth, init);

    if (method === "DELETE") {
      if (state.hold) await state.hold;
      const found = [...listings].find(([, item]) => item.auth === auth && item.path === path);

      if (!found) return response(401);

      if (state.remove === 204) listings.delete(found[0]);

      return response(state.remove);
    }

    return Response.json({ browsers: [], passkeys: [] });
  };

  const memory = memorySecrets();

  const secrets = HostSecrets.of({
    ...memory,
    remove: (key) =>
      Effect.suspend(() =>
        state.failSecret
          ? Effect.fail(new SecretStorageError({ store: "file", message: "locked" }))
          : memory.remove(key)
      ),
  });

  const build = Effect.gen(function* () {
    const keys = yield* loadHostRelayKeys;

    const host = new HostInfo({
      hostId: HostId.make(state.hostId),
      hostname: "Host",
      platform: "darwin",
      daemonVersion: "1.0.0",
      homeDir: "/tmp",
      startedAt: new Date().toISOString(),
    });

    return yield* WebAppAccess.build({
      host,
      store: webAppStore(db),
      keys: Effect.succeed(keys),
      request,
      enabled: () => true,
      connected: () => true,
      relayUrl: () => state.relay,
      serve: () => {
        throw new Error("unexpected session");
      },
      changed: () => {},
      peersChanged: () => {},
      push: () => {},
    });
  }).pipe(Effect.provideService(HostSecrets, secrets));

  // The Desktop App cannot POST until prepare returns; it rolls back a failed enable, not a failed prepare.
  const enable = Effect.fnUntraced(function* (
    route: WebAppAccess["Service"],
    login: string,
    afterPrepare: Effect.Effect<void> = Effect.void
  ) {
    const account = person(login);
    const signed = yield* route.prepare(account);
    yield* afterPrepare;
    const url = `${account.issuer}/v1/hosts`;

    const result = yield* Effect.promise(() =>
      request(url, { method: "POST", body: JSON.stringify(signed) })
    );

    if (!result.ok) return yield* Effect.fail(new Error(`POST ${result.status}`));

    const { hostCapability } = Schema.decodeUnknownSync(
      Schema.Struct({ hostCapability: Schema.String })
    )(yield* Effect.promise(() => result.json()));

    return yield* route.enable(account, Redacted.make(hostCapability)).pipe(
      Effect.tapError(() =>
        Effect.promise(() =>
          request(`${url}/${state.hostId}`, {
            method: "DELETE",
            headers: { Authorization: `Capability ${hostCapability}` },
          })
        )
      )
    );
  });

  return { db, build, enable, listings, state, calls, puts, signals };
};
