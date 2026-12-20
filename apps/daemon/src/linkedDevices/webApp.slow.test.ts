/** Web App access through the Daemon's socket and a real Polaris Relay (ADR 0148). */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectRpcWith } from "@polaris/client";
import {
  encodeWebAppInit,
  ExtensionDaemonRpcs,
  InviteId,
  SessionId,
  ShareTarget,
  PersonId,
  LinkedDeviceId,
  WEB_APP_BROWSER_IDLE_EXPIRY_MS,
  WEB_APP_PASSKEY_AMR,
  WEB_APP_STATEMENT_LIFETIME_S,
  WEB_APP_STATEMENT_TYP,
  WebAppAccount,
  type WebAppAnnouncement,
  WebAppBrowser,
  WebAppHostFeed,
  WebAppHostRegistration,
  webAppHostRegistrationMessage,
  WebAppPasskey,
  WebAppStatementClaims,
} from "@polaris/protocol";
import { fromBase64Url, relayAddress, toBase64Url, verifyEd25519 } from "@polaris/protocol/relay";
import { generateRelayIdentity, signEd25519 } from "@polaris/protocol/relay/party";
import { Effect, Exit, Fiber, Option, Redacted, Schedule, Schema, Stream } from "effect";
import { scopedTempDir } from "../platform/tempDir.testing.ts";
import { HostSecrets } from "../secrets/index.ts";
import type { Fetch } from "../shares/jwks.ts";
import { startServer } from "../transport/server.ts";
import { connectAt, DESKTOP_KEY, hello, outcome } from "../transport/userAccessServer.testing.ts";
import {
  DeviceSocket,
  makeDevice,
  sessionMux,
  startRelay,
  type TestDevice,
} from "./device.testing.ts";

const account = new WebAppAccount({
  issuer: "https://issuer.example.test",
  personId: PersonId.make("person-1"),
  login: "test-pilot",
  name: "Test Pilot",
});

const capability = "test-host-capability";

const passkey = new WebAppPasskey({
  passkeyId: "key-1",
  name: "Test passkey",
  createdAt: "2026-01-01T00:00:00.000Z",
});

const browser = (device: TestDevice) =>
  new WebAppBrowser({
    relayAddress: device.address,
    noiseKey: toBase64Url(device.noise.publicKey),
    deviceName: "Test browser",
  });

const bytes = (text: string) => Option.getOrThrow(fromBase64Url(text));

const part = (value: WebAppStatementClaims | { alg: string; kid: string; typ: string }) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const nowS = () => Math.floor(Date.now() / 1000);

/** Only the Account Server's HTTP boundary is fake. The Host verifies real Ed25519 statements. */
const fakeIssuer = (devices: ReadonlyArray<TestDevice>) => {
  const key = generateRelayIdentity();
  const kid = "issuer-key-1";
  const feed = new WebAppHostFeed({ browsers: devices.map(browser), passkeys: [passkey] });
  const etag = '"feed-1"';
  let hostPath = "";

  const request: Fetch = async (input, init) => {
    const url = new URL(input);
    const headers = new Headers(init?.headers);

    if (url.origin !== account.issuer) return new Response(null, { status: 404 });

    if (url.pathname === "/api/auth/jwks")
      return Response.json({
        keys: [{ kty: "OKP", crv: "Ed25519", alg: "EdDSA", kid, x: toBase64Url(key.publicKey) }],
      });

    if (headers.get("authorization") !== `Capability ${capability}`)
      return new Response(null, { status: 401 });

    if (url.pathname === hostPath && init?.method === "DELETE")
      return new Response(null, { status: 204 });

    if (url.pathname !== `${hostPath}/browsers`) return new Response(null, { status: 404 });

    if (headers.get("if-none-match") === etag) {
      const signal = init?.signal;

      // No changes to this feed: hold the next poll until the Host cancels it.
      if (signal && !signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true })
        );

      return new Response(null, { status: 304, headers: { etag } });
    }

    return Response.json(feed, { headers: { etag } });
  };

  const statement = (device: TestDevice, exp = nowS() + WEB_APP_STATEMENT_LIFETIME_S) => {
    const { relayAddress, noiseKey, deviceName } = browser(device);
    const iat = exp - WEB_APP_STATEMENT_LIFETIME_S;

    const claims = new WebAppStatementClaims({
      iss: account.issuer,
      aud: account.issuer,
      sub: account.personId,
      iat,
      exp,
      auth_time: iat - 60,
      amr: [WEB_APP_PASSKEY_AMR],
      cnf: { relayAddress, noiseKey },
      deviceName,
    });

    const signed = `${part({ alg: "EdDSA", kid, typ: WEB_APP_STATEMENT_TYP })}.${part(claims)}`;

    return `${signed}.${toBase64Url(signEd25519(key, new TextEncoder().encode(signed)))}`;
  };

  return {
    request,
    statement,
    register: (hostId: string) => {
      hostPath = `/v1/hosts/${hostId}`;
    },
  };
};

const boundHost = Effect.fnUntraced(function* (devices: ReadonlyArray<TestDevice>) {
  const root = yield* scopedTempDir("pl-web-", { short: true });

  const relay = yield* Effect.acquireRelease(
    Effect.promise(() => startRelay()),
    (running) => Effect.promise(running.stop)
  );

  const issuer = fakeIssuer(devices);

  const server = yield* startServer({
    root,
    socketPath: join(root, "d.sock"),
    lockPath: join(root, "d.lock"),
    secrets: HostSecrets.memory(),
    relayDefaultUrl: relay.url,
    webAppFetch: issuer.request,
  });

  const { client: desktop } = yield* connectAt(server.socketPath);
  yield* desktop.hello(hello(DESKTOP_KEY));
  expect(yield* desktop["webAppAccess.status"]()).toMatchObject({
    state: "off",
    account: null,
    connected: false,
    issuerSeenAt: null,
  });
  const route = yield* desktop["relayRoute.enable"]({});
  const { issuer: origin, personId } = account;
  const signed = yield* desktop["webAppAccess.prepare"]({ issuer: origin, personId });

  const host = Schema.decodeSync(Schema.fromJsonString(WebAppHostRegistration))(
    signed.registration
  );

  expect(host).toMatchObject({
    hostId: server.hostInfo.hostId,
    issuer: origin,
    personId,
    relayUrl: relay.url,
    relayAddress: route.hostAddress,
    noiseKey: route.hostNoiseKey,
  });
  const key = bytes(signed.key);
  expect(yield* Effect.promise(() => relayAddress(key))).toBe(host.relayAddress);
  expect(
    yield* Effect.promise(() =>
      verifyEd25519(key, webAppHostRegistrationMessage(signed.registration), bytes(signed.sig))
    )
  ).toBe(true);
  expect((yield* desktop["webAppAccess.status"]()).state).toBe("off");

  issuer.register(host.hostId);

  const enabled = yield* desktop["webAppAccess.enable"]({
    account,
    hostCapability: Redacted.make(capability),
  });

  expect(enabled).toMatchObject({ state: "on", account });
  yield* desktop["webAppAccess.status"]().pipe(
    Effect.repeat({
      until: (status) => status.connected && status.issuerSeenAt !== null,
      schedule: Schedule.spaced("25 millis"),
    }),
    Effect.timeout("10 seconds")
  );

  const announcements = (ready: (items: ReadonlyArray<WebAppAnnouncement>) => boolean) =>
    desktop["webAppAccess.watchAnnouncements"]().pipe(
      Stream.filter(ready),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
      Effect.timeout("10 seconds")
    );

  // Seeing the initial passkey means the Host has consumed the feed, not just fetched its JWKS.
  const [added] = yield* announcements((items) => items.length > 0);

  if (added === undefined) throw new Error("missing passkey announcement");
  expect(added._tag).toBe("PasskeyAdded");
  expect(added).toMatchObject({ account, passkey });
  yield* desktop["webAppAccess.acknowledge"]({ id: added.id });

  return {
    desktop,
    host,
    announcements,
    socketPath: server.socketPath,
    statement: issuer.statement,
  };
});

type BoundHost = Effect.Success<ReturnType<typeof boundHost>>;

const openPeer = Effect.fnUntraced(function* (
  { host, statement }: BoundHost,
  device: TestDevice,
  exp?: number | "phone"
) {
  const socket = yield* Effect.acquireRelease(
    Effect.promise(() => DeviceSocket.connect(host.relayUrl, device.identity)),
    (opened) => Effect.sync(() => opened.close())
  );

  const mux = sessionMux(socket, host.relayAddress);

  const open = (jwt?: string) =>
    Effect.promise(() =>
      mux.open(
        bytes(host.noiseKey),
        device.noise,
        jwt === undefined ? undefined : encodeWebAppInit(jwt)
      )
    );

  const transport = yield* open(exp === "phone" ? undefined : statement(device, exp));

  if (transport === null) throw new Error("the Host refused the relay peer");
  const { client } = yield* connectRpcWith(ExtensionDaemonRpcs, transport);
  // Even presenting the enrolled app's test key cannot give a Linked Device User access.
  expect((yield* client.hello(hello(DESKTOP_KEY, "Browser"))).userAccess).toBe(false);

  return { client, open };
});

test("a signed browser is announced as a Linked Device, cannot grant access or hide its arrival, and unlink cuts it off", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const device = yield* Effect.promise(makeDevice);
        const bound = yield* boundHost([device]);
        const { desktop, announcements } = bound;
        expect(yield* desktop["devices.list"]()).toEqual([]);
        const added = yield* announcements((items) => items.length > 0).pipe(Effect.forkScoped);
        const { client, open } = yield* openPeer(bound, device);
        const [linked] = yield* client["devices.list"]();

        if (linked === undefined) throw new Error("the admitted browser isn't listed");
        expect(linked).toMatchObject({
          name: browser(device).deviceName,
          relayAddress: device.address,
          noiseKey: browser(device).noiseKey,
          kind: "web-app",
          unlinkedAt: null,
        });
        expect(Date.parse(linked.expiresAt ?? "") - Date.parse(linked.lastUsedAt ?? "")).toBe(
          WEB_APP_BROWSER_IDLE_EXPIRY_MS
        );
        const [arrival] = yield* Fiber.join(added);

        if (arrival === undefined) throw new Error("missing browser announcement");
        expect(arrival._tag).toBe("BrowserAdmitted");
        expect(arrival).toMatchObject({ account, device: { id: linked.id, kind: "web-app" } });
        const acknowledge = { id: arrival.id };
        expect(yield* Effect.flip(client["webAppAccess.acknowledge"](acknowledge))).toMatchObject({
          reason: "web-app-browser",
        });
        expect(yield* announcements(() => true)).toEqual([arrival]);
        yield* desktop["webAppAccess.acknowledge"](acknowledge);
        yield* desktop["webAppAccess.acknowledge"](acknowledge);
        expect(yield* announcements(() => true)).toEqual([]);

        const { client: waiting } = yield* connectAt(bound.socketPath);
        yield* waiting.hello(hello("c".repeat(64), "Waiting desktop"));

        const pending = yield* desktop["userAccess.watch"]().pipe(
          Stream.runHead,
          Effect.map(Option.getOrThrow)
        );

        const request = pending.requests[0];

        if (request === undefined)
          throw new Error("the second Desktop App didn't request User access");
        expect(yield* outcome(client["userAccess.allow"]({ id: request.id }))).toBe(
          "NotGranted:userAccess.allow"
        );
        expect(yield* outcome(waiting["webAppAccess.disable"]())).toBe(
          "UserAccessRequired:webAppAccess.disable"
        );
        expect(
          yield* outcome(
            waiting["webAppAccess.approveRecovery"]({ code: Redacted.make("A012345678") })
          )
        ).toBe("UserAccessRequired:webAppAccess.approveRecovery");
        const other = yield* Effect.promise(makeDevice);
        expect(
          yield* outcome(
            client["devices.add"]({
              name: "Another device",
              relayAddress: other.address,
              noiseKey: toBase64Url(other.noise.publicKey),
            })
          )
        ).toBe("NotGranted:devices.add");
        expect((yield* desktop["devices.list"]()).map((item) => item.id)).toEqual([linked.id]);

        // A stored browser key alone must never open the ordinary Linked Device path.
        expect(yield* open()).toBeNull();
        expect((yield* client["devices.list"]()).map((item) => item.id)).toEqual([linked.id]);
        yield* desktop["devices.unlink"]({ id: linked.id });
        expect(
          Exit.isFailure(
            yield* Effect.exit(client["devices.list"]().pipe(Effect.timeout("2 seconds")))
          )
        ).toBe(true);
        expect(yield* open(bound.statement(device))).toBeNull();
        expect(yield* desktop["webAppAccess.disable"]()).toMatchObject({
          state: "off",
          account: null,
          connected: false,
        });
      })
    )
  );
}, 30_000);

test("the Host ends the session whose statement lapses but keeps the browser that refreshed", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const renewing = yield* Effect.promise(makeDevice);
        const lapsing = yield* Effect.promise(makeDevice);
        const bound = yield* boundHost([renewing, lapsing]);
        const exp = nowS() + 5;
        const kept = yield* openPeer(bound, renewing, exp);
        const left = yield* openPeer(bound, lapsing, exp);
        const connected = yield* left.client["devices.list"]();
        expect(connected.filter((item) => item.connectedSince != null)).toHaveLength(2);

        const refused = (statement: string) =>
          Effect.flip(
            kept.client["webAppAccess.refreshStatement"]({ statement: Redacted.make(statement) })
          );

        expect(yield* refused(bound.statement(lapsing))).toMatchObject({ reason: "device" });
        expect(yield* refused(bound.statement(renewing, exp))).toMatchObject({ reason: "expired" });

        const renewed = yield* kept.client["webAppAccess.refreshStatement"]({
          statement: Redacted.make(bound.statement(renewing)),
        });

        expect(Date.parse(renewed.expiresAt)).toBeGreaterThan((exp + 60) * 1000);

        // Let the Host's own presence change, not a sleep, mark the original deadline.
        yield* bound.desktop["devices.watch"]().pipe(
          Stream.filter((list) =>
            list.some(
              (item) => item.relayAddress === lapsing.address && item.connectedSince === null
            )
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("40 seconds")
        );
        expect(nowS()).toBeGreaterThanOrEqual(exp);
        const after = yield* kept.client["devices.list"]().pipe(Effect.timeout("3 seconds"));
        expect(
          after.filter((item) => item.connectedSince != null).map((item) => item.relayAddress)
        ).toEqual([renewing.address]);
        expect(
          Exit.isFailure(
            yield* Effect.exit(left.client["devices.list"]().pipe(Effect.timeout("2 seconds")))
          )
        ).toBe(true);
        yield* bound.desktop["webAppAccess.disable"]();
        expect(
          Exit.isFailure(
            yield* Effect.exit(kept.client["devices.list"]().pipe(Effect.timeout("2 seconds")))
          )
        ).toBe(true);
        const devices = yield* bound.desktop["devices.list"]();
        expect(devices.filter((device) => device.unlinkedAt === null)).toEqual([]);
      })
    )
  );
}, 60_000);

test("a phone can unlink a browser; a browser can unlink only itself and gets its reply before cutoff", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const browserPeer = yield* Effect.promise(makeDevice);
        const secondBrowser = yield* Effect.promise(makeDevice);
        const bound = yield* boundHost([browserPeer, secondBrowser]);
        const { desktop } = bound;
        const phone = yield* Effect.promise(makeDevice);
        const other = yield* Effect.promise(makeDevice);

        const add = (peer: TestDevice) =>
          desktop["devices.add"]({
            name: "Phone",
            relayAddress: peer.address,
            noiseKey: toBase64Url(peer.noise.publicKey),
          });

        const own = yield* add(phone);
        const another = yield* add(other);
        const mobile = yield* openPeer(bound, phone, "phone");
        const target = yield* openPeer(bound, browserPeer);
        const web = yield* openPeer(bound, secondBrowser);
        const listed = yield* mobile.client["devices.list"]();
        const browser = listed.find((d) => d.relayAddress === browserPeer.address);

        const caller = listed.find((d) => d.relayAddress === secondBrowser.address);

        if (!browser || !caller) throw new Error("browser missing");
        expect(
          yield* outcome(
            web.client["shares.create"]({
              target: ShareTarget.cases.Session.make({ sessionId: SessionId.make("session-test") }),
              personId: PersonId.make("other"),
              inviteeLogin: "other",
              role: "contributor",
              expiresAt: null,
              issuer: account.issuer,
              inviteId: InviteId.make("inv_test"),
              hostCapability: Redacted.make("test-invite"),
            })
          )
        ).toBe("NotGranted:shares.create");
        expect(yield* outcome(web.client["shares.list"]({ target: null }))).toBe(
          "NotGranted:shares.list"
        );
        expect(yield* mobile.client["shares.list"]({ target: null })).toEqual([]);
        // Desktop Apps hold User access, not links. Their user key is never a device id.
        const desktopId = LinkedDeviceId.make(DESKTOP_KEY);

        for (const { client } of [mobile, web]) {
          expect(
            yield* outcome(
              client["webAppAccess.approveRecovery"]({ code: Redacted.make("A012345678") })
            )
          ).toBe("NotGranted:webAppAccess.approveRecovery");
        }

        for (const id of [own.id, another.id, desktopId]) {
          expect(yield* outcome(mobile.client["devices.unlink"]({ id }))).toBe(
            "NotGranted:devices.unlink"
          );
          expect(yield* outcome(web.client["devices.unlink"]({ id }))).toBe(
            "NotGranted:devices.unlink"
          );
        }

        for (const id of [browser.id, caller.id]) {
          expect(yield* outcome(web.client["devices.unlink"]({ id }))).toBe(
            "NotGranted:devices.unlink"
          );
        }

        expect(
          (yield* desktop["devices.list"]()).filter((d) => d.unlinkedAt === null)
        ).toHaveLength(4);
        const removed = yield* mobile.client["devices.unlink"]({ id: browser.id });
        expect(removed.unlinkedAt).not.toBeNull();
        expect(
          Exit.isFailure(
            yield* Effect.exit(target.client["devices.list"]().pipe(Effect.timeout("2 seconds")))
          )
        ).toBe(true);
        expect(yield* target.open(bound.statement(browserPeer))).toBeNull();
        expect(
          (yield* web.client["devices.list"]())
            .filter((d) => d.unlinkedAt === null)
            .map((d) => d.id)
        ).toEqual(listed.filter((d) => d.id !== browser.id).map((d) => d.id));

        const signedOut = yield* web.client["devices.unlinkSelf"]().pipe(
          Effect.timeout("2 seconds")
        );

        expect(signedOut).toMatchObject({
          id: caller.id,
          kind: "web-app",
          noiseKey: caller.noiseKey,
        });
        expect(signedOut.unlinkedAt).not.toBeNull();
        const arrivals = yield* bound.announcements(() => true);
        expect(arrivals).toMatchObject([
          { device: { id: browser.id } },
          { device: { id: caller.id } },
        ]);

        for (const item of arrivals)
          yield* mobile.client["webAppAccess.acknowledge"]({ id: item.id });
        expect(yield* bound.announcements(() => true)).toEqual([]);

        const after = yield* desktop["devices.watch"]().pipe(
          Stream.filter((devices) =>
            devices.some((d) => d.id === caller.id && d.connectedSince === null)
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("2 seconds")
        );

        expect(after.find((d) => d.id === caller.id)?.unlinkedAt).toBe(signedOut.unlinkedAt);
        expect(after.filter((d) => d.unlinkedAt === null).map((d) => d.id)).toEqual([
          own.id,
          another.id,
        ]);
        expect(yield* web.open(bound.statement(secondBrowser))).toBeNull();
        yield* desktop["webAppAccess.disable"]();
      })
    )
  );
}, 30_000);
