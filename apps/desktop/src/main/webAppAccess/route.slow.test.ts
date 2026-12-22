/**
 * Turning Web App access on through the actual Account Server (apps/accounts on Postgres, a fake
 * GitHub): the binding step-up's approve, cancel, expiry and single use (ADR 0148).
 */
import { expect, setDefaultTimeout } from "bun:test";
import { createHash } from "node:crypto";
import { Accounts, type Authorizer, memoryAccountStore } from "@polaris/client/accounts";
import { WebAppAccessStatus, type WebAppAccount } from "@polaris/protocol";
import { Deferred, Effect, ManagedRuntime, Redacted } from "effect";
import {
  type Accounts as AccountServer,
  CookieJar,
  LOOPBACK,
  startAccounts,
} from "../../../../accounts/src/testing/harness.ts";
import { postgresSuite } from "../../../../accounts/src/testing/postgresTests.ts";
import { testHost } from "../../../../accounts/src/webApp/host.testing.ts";
import { passkeyBrowser } from "../../../../accounts/src/webApp/testing.ts";
import type { IpcError } from "../../shared/api.ts";
import { disable, enable, finishEnable, type PendingBind, type WebAppHost } from "./route.ts";

const { afterAll, beforeAll, test } = postgresSuite();

// Each test signs in through a real Account Server and adds a passkey.
setDefaultTimeout(60_000);

let server: AccountServer;

let nextPerson = 0;

beforeAll(async () => {
  server = await startAccounts({ webApp: true });
}, 60_000);

afterAll(() => server?.stop());

/** The Desktop App's PKCE sign-in, as the harness's browser drives it. */
const browserFor = (login: string, id: number) =>
  Effect.sync((): Authorizer => ({
    redirectUri: LOOPBACK,
    open: (url) =>
      Effect.promise(async () => {
        server.github.signInAs({ id, login, name: login, emails: [] });

        return (await server.browse(url, new CookieJar())).url;
      }),
  }));

/** A Host's route that signs each registration with its own Ed25519 key, as the Daemon does. */
const hostFor = (options: { readonly issuedAt?: string } = {}) => {
  let bound: { account: WebAppAccount; capability: string } | null = null;

  const status = () =>
    new WebAppAccessStatus({
      state: bound === null ? "off" : "on",
      account: bound?.account ?? null,
      connected: bound !== null,
      issuerSeenAt: null,
    });

  const route: WebAppHost = {
    status: Effect.sync(status),
    prepare: (_, personId) =>
      Effect.sync(() =>
        testHost(server, personId).signed(
          options.issuedAt === undefined ? {} : { issuedAt: options.issuedAt }
        )
      ),
    enable: (account, capability) =>
      Effect.sync(() => {
        bound = { account, capability: Redacted.value(capability) };

        return status();
      }),
    disable: Effect.sync(() => {
      bound = null;

      return status();
    }),
    acknowledge: () => Effect.void,
  };

  return { route, bound: () => bound };
};

/** A person with a passkey in a browser, and their Desktop App signed in through GitHub. */
const setup = async (options: { readonly issuedAt?: string } = {}) => {
  const owner = await passkeyBrowser(server, ++nextPerson);
  const { key } = await owner.add();
  const host = hostFor(options);

  let binds = 0;
  let bind = Promise.withResolvers<void>();

  const counting = (url: string, init?: RequestInit) => {
    if (init?.method === "POST" && new URL(url).pathname === "/v1/hosts") {
      binds += 1;
      bind.resolve();
      bind = Promise.withResolvers<void>();
    }

    return server.request(url, init);
  };

  const runtime = ManagedRuntime.make(
    Accounts.layer({ store: memoryAccountStore(), fetch: counting, clientId: "test" })
  );

  /** Until the Desktop App has asked the Account Server to bind `more` more times. */
  const asked = async (more: number) => {
    const target = binds + more;

    while (binds < target) await bind.promise;
  };

  const account = await runtime.runPromise(
    Accounts.use((a) =>
      Effect.scoped(a.signIn(server.origin, browserFor(`person-${nextPerson}`, nextPerson)))
    )
  );

  const run = <A>(effect: Effect.Effect<A, IpcError, Accounts>) =>
    runtime.runPromise(
      Effect.match(effect, {
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      })
    );

  const start = async () => {
    const started = await run(enable(host.route, account.id));

    if (!started.ok || started.value.pending === null)
      throw new Error("Expected the Account Server to ask for a passkey approval");

    return started.value.pending;
  };

  const approve = (pending: PendingBind) =>
    owner.approve(key, {
      bindHost: createHash("sha256").update(pending.signed.registration).digest("hex"),
    });

  return { host, run, start, approve, asked, accountId: account.id };
};

test("binding waits for the passkey approval of that registration, then turns the Host on", async () => {
  const { host, run, start, approve, asked } = await setup();
  const pending = await start();
  const finishing = run(finishEnable(host.route, pending, 20));

  await asked(2);
  expect(host.bound()).toBeNull();

  await approve(pending);
  const result = await finishing;

  expect(result.ok && result.value.state).toBe("on");
  expect(host.bound()?.capability).toMatch(/.+/);
});

test("an approval binds one registration: turning on again asks for a new one", async () => {
  const { host, run, start, approve } = await setup();
  const first = await start();

  await approve(first);
  expect((await run(finishEnable(host.route, first, 20))).ok).toBe(true);
  expect((await run(disable(host.route))).ok).toBe(true);

  const again = await start();

  expect(again.signed.registration).not.toBe(first.signed.registration);
  expect(host.bound()).toBeNull();
});

test("cancelling stops the wait; a later approval binds nothing", async () => {
  const { host, run, start, approve, asked } = await setup();
  const pending = await start();
  const finishing = run(finishEnable(host.route, pending, 20));

  await asked(1);
  await Effect.runPromise(Deferred.succeed(pending.cancelled, undefined));
  const result = await finishing;

  await approve(pending);

  expect(result.ok ? null : result.error.code).toBe("ApprovalCancelled");
  expect(host.bound()).toBeNull();
});

test("a registration past its five minutes is refused and binds nothing", async () => {
  const signedAgo = async (minutes: number) => {
    const issuedAt = new Date(Date.now() - minutes * 60_000).toISOString();
    const { host, run, accountId } = await setup({ issuedAt });
    const started = await run(enable(host.route, accountId));

    return { started, bound: host.bound() };
  };

  // Inside its five minutes the same registration reaches the passkey approval.
  expect((await signedAgo(4)).started).toMatchObject({
    ok: true,
    value: { step: { kind: "approve" } },
  });

  const { started, bound } = await signedAgo(6);

  expect(started.ok ? null : started.error.message).toBe("InvalidRegistration");
  expect(bound).toBeNull();
});
