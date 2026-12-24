import { Database } from "bun:sqlite";
import { expect, jest, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  encodeWebAppInit,
  HostId,
  HostInfo,
  PersonId,
  WebAppAccount,
  WebAppPasskey,
  WebAppStatementClaims,
  WEB_APP_STATEMENT_TYP,
} from "@polaris/protocol";
import {
  decodePushMessage,
  encodePushMessage,
  type PushMessage,
  RelayAddress,
} from "@polaris/protocol/relay";
import {
  acceptHandshake,
  generateStaticKeyPair,
  RelayInitiator,
} from "@polaris/protocol/relay/party";
import { Effect, Option, Redacted, Stream } from "effect";
import { HostSecrets } from "../../secrets/index.ts";
import type { Fetch } from "../../shares/jwks.ts";
import { loadHostRelayKeys } from "../keys.ts";
import { DeviceSession } from "../session.ts";
import { settle } from "./listing.testing.ts";
import { WebAppAccess } from "./index.ts";
import { webAppStore } from "./store.ts";

const host = new HostInfo({
  hostId: HostId.make("host-1"),
  hostname: "Test Host",
  platform: "darwin",
  daemonVersion: "1.0.0",
  homeDir: "/tmp",
  startedAt: new Date().toISOString(),
});

const account = (issuer: string) =>
  new WebAppAccount({ issuer, personId: PersonId.make("test"), login: "test", name: "Test" });

const first = account("https://one.test");

const second = account("https://two.test");

const token = Redacted.make("first-capability");

const passkey = new WebAppPasskey({
  passkeyId: "one",
  name: "Personal passkey",
  createdAt: host.startedAt,
});

const peer = {
  deviceName: "Browser",
  noiseKey: Buffer.alloc(32, 1).toString("base64url"),
  relayAddress: RelayAddress.make(Buffer.alloc(16, 2).toString("base64url")),
};

const keys = generateKeyPairSync("ed25519");

const jwk = keys.publicKey.export({ format: "jwk" });

// The two issuers deliberately publish the same signing key. Only the Host's binding distinguishes them.
const init = (person: WebAppAccount, device = peer) => {
  const iat = Math.floor(Date.now() / 1000);

  const claims = new WebAppStatementClaims({
    iss: person.issuer,
    aud: person.issuer,
    sub: person.personId,
    iat,
    exp: iat + 900,
    auth_time: iat,
    amr: ["passkey"],
    cnf: device,
    deviceName: peer.deviceName,
  });

  const header = { kid: "first", alg: "EdDSA", typ: WEB_APP_STATEMENT_TYP };

  const body = [header, claims]
    .map((value) => Buffer.from(JSON.stringify(value)).toString("base64url"))
    .join(".");

  return encodeWebAppInit(
    `${body}.${sign(null, Buffer.from(body), keys.privateKey).toString("base64url")}`
  );
};

const fixture = (db: Database) => {
  const store = webAppStore(db);
  const pushes: PushMessage[] = [];

  const requests: Array<{
    url: string;
    method: string;
    auth: string | null;
    signal?: AbortSignal | null | undefined;
  }> = [];

  const state = { relay: true, reachable: true, passkeys: [passkey], relayUrl: "wss://relay.test" };
  let poll: Promise<Response> | undefined;

  const setPoll = (next?: Promise<Response>) => {
    poll = next;
  };

  let put: PromiseWithResolvers<string> | undefined;

  const nextPut = () => {
    put = Promise.withResolvers<string>();

    return put.promise;
  };

  const request: Fetch = async (url, init) => {
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    requests.push({ url, method, auth, signal: init?.signal });

    if (!state.reachable) return new Response(null, { status: 503 });

    if (url.endsWith("/api/auth/jwks")) return Response.json({ keys: [{ ...jwk, kid: "first" }] });

    if (method === "PUT") put?.resolve(await new Response(init?.body).text());

    if (method !== "GET") return new Response(null, { status: 204 });

    if (poll) return poll;

    return Response.json(
      { browsers: [peer], passkeys: state.passkeys },
      { headers: { etag: '"snapshot"' } }
    );
  };

  const build = Effect.gen(function* () {
    const keys = yield* loadHostRelayKeys;

    return yield* WebAppAccess.build({
      host,
      store,
      keys: Effect.succeed(keys),
      request,
      enabled: () => state.relay,
      connected: () => state.relay,
      relayUrl: () => state.relayUrl,
      serve: () => {},
      changed: () => {},
      peersChanged: () => {},
      push: (message) => pushes.push(message),
    });
  });

  return { store, requests, pushes, state, build, nextPut, setPoll };
};

const notice = (route: WebAppAccess["Service"]) =>
  route.watch.pipe(
    Stream.filter((items) => items.length > 0),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeout("1 second")
  );

test("off is inert; a relay, an HTTPS origin and usable issuer keys are required before binding", async () => {
  using db = new Database(":memory:");
  const { build, requests, state, store } = fixture(db);
  await Effect.runPromise(
    Effect.gen(function* () {
      const route = yield* build;
      expect((yield* route.status).state).toBe("off");
      expect((yield* Effect.flip(route.refresh(null, token))).reason).toBe("route-off");
      state.relay = false;
      expect((yield* Effect.flip(route.prepare(first))).reason).toBe("relay-off");
      expect((yield* Effect.flip(route.enable(first, token))).reason).toBe("relay-off");
      state.relay = true;

      for (const origin of ["http://localhost", "https://one.test/path", "https://user@one.test"]) {
        const invalid = account(origin);
        expect((yield* Effect.flip(route.prepare(invalid))).reason).toBe("invalid-account");
        expect((yield* Effect.flip(route.enable(invalid, token))).reason).toBe("invalid-account");
      }

      expect(requests).toEqual([]);
      state.reachable = false;
      expect((yield* Effect.flip(route.enable(first, token))).reason).toBe("issuer-unreachable");
      expect(store.current()).toBeNull();
      expect(requests.map(({ url, auth }) => [url, auth])).toEqual([
        ["https://one.test/api/auth/jwks", null],
      ]);
      expect((yield* route.disable).account).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(HostSecrets.memory()))
  );
});

test("only the bound issuer and person can open the Host; switching bindings invalidates an unfinished admission", async () => {
  using db = new Database(":memory:");
  const { build, store, pushes } = fixture(db);
  await Effect.runPromise(
    Effect.gen(function* () {
      const route = yield* build;

      const admit = (person: WebAppAccount) =>
        route.admit(peer.relayAddress, peer.noiseKey, init(person));

      expect(admit(first)).toBeNull();
      yield* route.enable(first, token);
      yield* notice(route);
      const pending = admit(first);

      if (pending?.kind !== "web-app") throw new Error("expected a browser admission");
      expect(store.active()).toEqual([]);
      expect(admit(second)).toBeNull();
      yield* route.enable(second, Redacted.make("second-capability"));
      expect(pending.commit()).toBeNull();
      expect(admit(first)).toBeNull();
      expect(store.active()).toEqual([]);
      const fresh = admit(second);

      if (fresh?.kind !== "web-app") throw new Error("the new Account was not admitted");
      expect(fresh.commit()).not.toBeNull();
      expect(store.active()).toMatchObject([{ kind: "web-app", name: peer.deviceName }]);
      const arrivals = pushes.filter((message) => message.category === "web-app-access");
      expect(
        arrivals.map((message) => Option.getOrThrow(decodePushMessage(encodePushMessage(message))))
      ).toMatchObject([
        {
          kind: "web-app-access",
          sessionId: "",
          deviceId: store.active()[0]?.id,
          title: `Web App signed in: ${peer.deviceName}`,
          body: `A new browser signed in as @${second.login} and can open Test Host. Not you? Unlink it in Devices.`,
        },
      ]);

      const other = new WebAppAccount({
        issuer: second.issuer,
        login: second.login,
        name: second.name,
        personId: PersonId.make("other"),
      });

      yield* route.enable(other, Redacted.make("other-capability"));
      expect(admit(second)).toBeNull();
      expect(store.active()).toEqual([]);
      expect(admit(other)?.kind).toBe("web-app");
      yield* route.disable;
      expect(admit(other)).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(HostSecrets.memory()))
  );
});

test("a Host that restarts with the Relay route off still expires idle browsers without polling", async () => {
  using db = new Database(":memory:");
  const { build, store, requests, state } = fixture(db);
  state.relay = false;
  const iat = Math.floor(Date.now() / 1000) - 15 * 86_400;
  store.bind({ account: first, id: crypto.randomUUID() }, iat * 1000, host.hostId);

  const claims = new WebAppStatementClaims({
    iss: first.issuer,
    aud: first.issuer,
    sub: first.personId,
    iat,
    exp: iat + 900,
    auth_time: iat,
    amr: ["passkey"],
    cnf: peer,
    deviceName: peer.deviceName,
  });

  store.admit(first, claims, iat * 1000);
  await Effect.runPromise(build.pipe(Effect.scoped, Effect.provide(HostSecrets.memory())));
  expect(store.list().map((device) => device.unlinkedAt !== null)).toEqual([true]);
  expect(store.pending()).toMatchObject([{ device: { name: peer.deviceName } }]);
  expect(requests).toEqual([]);
});

test("the Host restores one binding and its pending changes, re-registers and drops each capability with its own Account", async () => {
  using db = new Database(":memory:");
  const { build, store, requests, state, pushes, nextPut } = fixture(db);
  await Effect.runPromise(
    Effect.gen(function* () {
      const initial = yield* Effect.scoped(
        Effect.gen(function* () {
          const route = yield* build;
          yield* route.enable(first, token);
          const items = yield* notice(route);
          expect(items.map((item) => item._tag)).toEqual(["PasskeyAdded"]);
          expect(route.browsers.peers()).toEqual([peer.relayAddress]);
          expect(pushes).toMatchObject([
            {
              kind: "web-app-access",
              sessionId: "",
              title: "Passkey added",
              body: passkey.name,
              category: null,
            },
          ]);
          expect(requests[1]).toMatchObject({
            url: "https://one.test/v1/hosts/host-1/browsers?wait=60",
            auth: "Capability first-capability",
          });

          return items;
        })
      );

      expect(requests[1]?.signal?.aborted).toBe(true);
      state.relayUrl = "wss://changed.test";
      const put = nextPut();
      const restored = yield* build;
      expect((yield* restored.status).account).toEqual(first);
      const registration = yield* Effect.promise(() => put);
      expect(registration).toContain(state.relayUrl);
      expect(requests.findLast((item) => item.method === "PUT")?.auth).toBe(
        "Capability first-capability"
      );
      expect(yield* notice(restored)).toEqual(initial);

      for (const item of initial) yield* restored.acknowledge(item.id, null);
      state.relay = false;
      const count = requests.length;
      yield* restored.relayChanged;
      expect(requests).toHaveLength(count);
      expect(restored.browsers.peers()).toEqual([]);
      state.relay = true;
      state.passkeys = [];
      yield* restored.relayChanged;
      expect((yield* notice(restored)).map((item) => item._tag)).toEqual(["PasskeyRemoved"]);
      expect(pushes.map((item) => item.title)).toEqual(["Passkey added", "Passkey removed"]);
      expect((yield* restored.enable(second, Redacted.make("second-capability"))).account).toEqual(
        second
      );
      expect(store.pending()).toEqual([]);
      expect((yield* restored.disable).state).toBe("off");
      yield* restored.disable;
      expect(store.current()).toBeNull();
      expect(
        requests.filter((item) => item.method === "DELETE").map(({ url, auth }) => [url, auth])
      ).toEqual([
        ["https://one.test/v1/hosts/host-1", "Capability first-capability"],
        ["https://two.test/v1/hosts/host-1", "Capability second-capability"],
      ]);
    }).pipe(Effect.scoped, Effect.provide(HostSecrets.memory()))
  );
});

test.each([401, 404])(
  "poll %i ends sessions, withdraws peers and requires explicit re-enablement across restart",
  async (status) => {
    using db = new Database(":memory:");
    const { build, store, setPoll, requests } = fixture(db);
    const poll = Promise.withResolvers<Response>();
    setPoll(poll.promise);
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const route = yield* build;
            yield* route.enable(first, token);
            route.browsers.feed([peer]);
            const open = route.admit(peer.relayAddress, peer.noiseKey, init(first));

            if (open?.kind !== "web-app") throw new Error("missing admission");
            const key = generateStaticKeyPair();
            const hello = new RelayInitiator(generateStaticKeyPair(), key.publicKey).init;

            const session = new DeviceSession(
              peer.relayAddress,
              acceptHandshake(key, hello, () => true).session,
              {
                send: () => Promise.resolve(),
                ended: (ended) => route.browsers.ended(ended),
              }
            );

            open.commit()?.(session);
            expect(store.active()).toHaveLength(1);
            poll.resolve(new Response(null, { status }));
            yield* settle;
            expect(session.isClosed).toBe(true);
            expect(route.browsers.peers()).toEqual([]);
            expect(store.active()).toEqual([]);
            expect(open.commit()).toBeNull();
            expect(store.pending()).toMatchObject([{ device: { name: peer.deviceName } }]);
            expect(yield* route.status).toMatchObject({
              connected: false,
              needsAttention: "binding-gone",
            });
            yield* route.relayChanged;
          })
        );
        const restored = yield* build;
        yield* settle;
        expect(yield* restored.status).toMatchObject({
          connected: false,
          needsAttention: "binding-gone",
        });
        expect(requests.filter((r) => r.url.includes("/browsers?"))).toHaveLength(1);
        setPoll();
        yield* restored.enable(first, Redacted.make("new-capability"));
        yield* settle;
        expect((yield* restored.status).connected).toBe(true);
        expect(restored.browsers.peers()).toEqual([peer.relayAddress]);
      }).pipe(Effect.scoped, Effect.provide(HostSecrets.memory()))
    );
  }
);

test("V-474: an unreachable Account Server admits known browsers for one statement's life, then none until it answers", async () => {
  using db = new Database(":memory:");
  const { build, state } = fixture(db);
  jest.useFakeTimers();

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const route = yield* build;
        yield* route.enable(first, token);
        yield* settle;
        expect(route.browsers.peers()).toEqual([peer.relayAddress]);
        state.reachable = false;
        const admit = () => route.admit(peer.relayAddress, peer.noiseKey, init(first));

        const connect = () => {
          const key = generateStaticKeyPair();
          const hello = new RelayInitiator(generateStaticKeyPair(), key.publicKey).init;

          const session = new DeviceSession(
            peer.relayAddress,
            acceptHandshake(key, hello, () => true).session,
            { send: () => Promise.resolve(), ended: (ended) => route.browsers.ended(ended) }
          );

          const open = admit();

          if (open?.kind !== "web-app") throw new Error("the browser was not admitted");
          open.commit()?.(session);

          return { open, session };
        };

        jest.advanceTimersByTime(10 * 60_000);
        yield* settle;
        const { open, session } = connect();
        expect(session.isClosed).toBe(false);
        // The statement just used outlives the bound by ten minutes; the session does not.
        jest.advanceTimersByTime(5 * 60_000);
        yield* settle;
        expect(session.isClosed).toBe(true);
        expect(route.browsers.peers()).toEqual([]);
        expect(admit()).toBeNull();
        expect(open.commit()).toBeNull();
        expect(yield* Effect.flip(route.refresh(null, token))).toMatchObject({
          reason: "issuer-unreachable",
        });
        state.reachable = true;
        jest.advanceTimersByTime(60_000);
        yield* settle;
        expect(route.browsers.peers()).toEqual([peer.relayAddress]);
        expect(admit()?.kind).toBe("web-app");
      }).pipe(Effect.scoped, Effect.provide(HostSecrets.memory()))
    );
  } finally {
    jest.useRealTimers();
  }
});

test("arrival pushes are paced per Account across rebinds without dropping notices or passkey pushes", async () => {
  using db = new Database(":memory:");
  const { build, store, pushes } = fixture(db);
  await Effect.runPromise(
    Effect.gen(function* () {
      const route = yield* build;

      const arrive = (person: WebAppAccount, n: number) => {
        const device = { ...peer, noiseKey: Buffer.alloc(32, n).toString("base64url") };
        const open = route.admit(device.relayAddress, device.noiseKey, init(person, device));

        if (open?.kind !== "web-app" || !open.commit()) throw new Error("missing admission");
        const [browser] = store.active();

        if (!browser) throw new Error("not listed");
        route.browsers.unlink(browser.id);
      };

      yield* route.enable(first, token);

      for (let n = 1; n <= 10; n++) arrive(first, n);
      yield* route.enable(second, Redacted.make("other"));
      arrive(second, 11);
      yield* route.enable(first, Redacted.make("again"));
      arrive(first, 12);
      yield* settle;
      expect(pushes.filter((item) => item.category !== null)).toHaveLength(4);
      expect(pushes.filter((item) => item.title === "Passkey added")).toHaveLength(3);
      expect(store.pending().filter((item) => "device" in item)).toHaveLength(12);
    }).pipe(Effect.scoped, Effect.provide(HostSecrets.memory()))
  );
});
