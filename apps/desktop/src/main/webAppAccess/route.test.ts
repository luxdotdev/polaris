import { describe, expect, test } from "bun:test";
import { Accounts, memoryAccountStore } from "@polaris/client/accounts";
import { fakeAccountServer } from "@polaris/client/accounts/testing";
import {
  PersonId,
  POLARIS_CLOUD_ACCOUNTS_URL,
  WebAppAccessError,
  WebAppAccessStatus,
  type WebAppAccount,
} from "@polaris/protocol";
import { createHash } from "node:crypto";
import { Deferred, Effect, Fiber, ManagedRuntime, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { IpcError } from "../../shared/api.ts";
import { toIpcError } from "../hosts.ts";
import {
  approvalDelay,
  disable,
  enable,
  finishEnable,
  type PendingBind,
  type WebAppHost,
} from "./route.ts";

const Posted = Schema.Struct({ registration: Schema.String });

const sig = "s".repeat(86);

const relayKey = "k".repeat(43);

/** A Host's route as the Daemon keeps it: off until enabled with an Account and a capability. */
const fakeHost = (
  options: { readonly refusesEnable?: boolean; readonly issuedAt?: string } = {}
) => {
  let bound: { account: WebAppAccount; capability: string } | null = null;
  const prepared: Array<{ issuer: string; personId: string }> = [];

  const status = () =>
    new WebAppAccessStatus({
      state: bound === null ? "off" : "on",
      account: bound?.account ?? null,
      connected: bound !== null,
      issuerSeenAt: null,
    });

  const route: WebAppHost = {
    status: Effect.sync(status),
    prepare: (issuer, personId) =>
      Effect.sync(() => {
        prepared.push({ issuer, personId });

        return {
          registration: JSON.stringify({
            v: 1,
            hostId: "host-1",
            name: "studio",
            issuer,
            personId,
            relayAddress: "r".repeat(43),
            relayUrl: "wss://relay.example",
            noiseKey: "n".repeat(43),
            daemonVersion: "0.0.0",
            issuedAt: options.issuedAt ?? new Date().toISOString(),
          }),
          key: relayKey,
          sig,
        };
      }),
    enable: (account, capability) =>
      Effect.suspend(() => {
        if (options.refusesEnable === true)
          return Effect.fail(
            toIpcError(new WebAppAccessError({ reason: "relay-off", message: "Turn on the relay" }))
          );
        bound = { account, capability: Redacted.value(capability) };

        return Effect.succeed(status());
      }),
    disable: Effect.sync(() => {
      bound = null;

      return status();
    }),
    acknowledge: () => Effect.void,
  };

  return { route, prepared, bound: () => bound };
};

/** The Account Server's `/v1/hosts`, over the fake server's sessions. */
const accountServer = (
  options: { readonly passkey?: boolean; readonly approval?: boolean } = {}
) => {
  const server = fakeAccountServer(POLARIS_CLOUD_ACCOUNTS_URL);
  const hosts = new Map<string, string>();
  const posted: Array<unknown> = [];
  /** Registrations approved in Account Settings, by the hex SHA-256 the URL carries. */
  const approved = new Set<string>();
  let asked = 0;
  let ask = Promise.withResolvers<void>();

  const signedIn = async (init?: RequestInit) =>
    (await server.fetch(`${server.origin}/v1/me`, { headers: init?.headers })).ok;

  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const { pathname } = new URL(url);

    if (!pathname.startsWith("/v1/hosts")) return server.fetch(url, init);

    if (init?.method === "DELETE") {
      const hostId = decodeURIComponent(pathname.replace("/v1/hosts/", ""));
      const capability = hosts.get(hostId);

      if (
        !capability ||
        new Headers(init.headers).get("authorization") !== `Capability ${capability}`
      )
        return refusal("Unauthorized", 401);

      hosts.delete(hostId);

      return new Response(null, { status: 204 });
    }

    if (!(await signedIn(init))) return refusal("Unauthorized", 401);

    if (hosts.has("host-1")) return refusal("InvalidRegistration", 400);

    if (options.passkey === false) return refusal("PasskeyRequired", 403);
    const body: unknown = await new Request(url, init).json();
    const { registration } = Schema.decodeUnknownSync(Posted)(body);
    const hash = createHash("sha256").update(registration).digest("hex");
    asked += 1;
    ask.resolve();
    ask = Promise.withResolvers<void>();

    if (options.approval === true && !approved.has(hash))
      return refusal("HostApprovalRequired", 403);

    posted.push(body);
    const hostCapability = `cap-${posted.length}`;
    hosts.set("host-1", hostCapability);

    return Response.json({ hostId: "host-1", hostCapability });
  };

  return {
    server,
    fetch,
    hosts,
    posted,
    approved,
    asked: () => asked,
    /** Waits until the server was asked to bind `count` times. */
    askedTimes: async (count: number) => {
      while (asked < count) await ask.promise;
    },
  };
};

/** The Account Server's tagged refusal body, as it sends it on the wire. */
const refusal = (tag: string, status: number) =>
  Response.json(Object.fromEntries([["_tag", tag]]), { status });

const setup = async (
  options: {
    readonly passkey?: boolean;
    readonly refusesEnable?: boolean;
    readonly approval?: boolean;
    readonly issuedAt?: string;
  } = {}
) => {
  const cloud = accountServer(options);
  const host = fakeHost(options);

  const runtime = ManagedRuntime.make(
    Accounts.layer({ store: memoryAccountStore(), fetch: cloud.fetch, clientId: "test" })
  );

  const account = await runtime.runPromise(
    Accounts.use((a) => Effect.scoped(a.signIn(cloud.server.origin, cloud.server.browser())))
  );

  const run = <A>(effect: Effect.Effect<A, IpcError, Accounts>) =>
    runtime.runPromise(
      Effect.match(effect, {
        onFailure: (error) => ({ ok: false as const, error }),
        onSuccess: (value) => ({ ok: true as const, value }),
      })
    );

  const turnOn = async (accountId: string) => {
    const result = await run(enable(host.route, accountId));

    return result.ok ? { ok: true as const, value: result.value.step } : result;
  };

  return { cloud, host, account, run, turnOn };
};

describe("turning Web App access on", () => {
  test("the Host's signed registration is bound with the session, and its capability reaches the Host", async () => {
    const { cloud, host, account, turnOn } = await setup();

    const result = await turnOn(account.id);

    expect(host.prepared).toEqual([
      { issuer: POLARIS_CLOUD_ACCOUNTS_URL, personId: account.personId },
    ]);
    expect(cloud.posted).toMatchObject([{ key: relayKey, sig }]);
    expect(JSON.stringify(cloud.posted)).toContain("host-1");
    expect(host.bound()?.capability).toBe("cap-1");
    expect(host.bound()?.account.login).toBe("octocat");
    expect(result.ok && result.value).toEqual({
      kind: "on",
      view: {
        state: "on",
        connected: true,
        account: {
          issuer: POLARIS_CLOUD_ACCOUNTS_URL,
          personId: account.personId,
          login: "octocat",
          serverLabel: "Polaris Cloud",
        },
        accountId: account.id,
        bindingGone: false,
      },
    });
  });

  test("an Account without a passkey is refused as PasskeyRequired, and the Host stays off", async () => {
    const { host, account, turnOn } = await setup({ passkey: false });

    const result = await turnOn(account.id);

    expect(result.ok ? null : result.error).toEqual({
      code: "PasskeyRequired",
      message: "Add a passkey to @octocat in Account Settings first.",
    });
    expect(host.bound()).toBeNull();
  });

  test("a refused enable leaves no listing and the same Host can retry", async () => {
    const options = { refusesEnable: true };
    const { cloud, host, account, turnOn } = await setup(options);

    const result = await turnOn(account.id);

    expect(result.ok ? null : result.error.message).toBe("Turn on the relay");
    expect(cloud.hosts.size).toBe(0);

    options.refusesEnable = false;
    const retry = await turnOn(account.id);

    expect(retry.ok && retry.value.kind).toBe("on");
    expect(host.bound()?.capability).toBe(cloud.hosts.get("host-1"));
  });

  test("an Account not signed in here can't turn it on, and nothing is bound", async () => {
    const { cloud, host, turnOn } = await setup();

    const result = await turnOn("someone-else");

    expect(result.ok ? null : result.error.code).toBe("SignedOut");
    expect(host.prepared).toEqual([]);
    expect(cloud.posted).toEqual([]);
  });
});

test("turning it off reads the Host as off, with no Account", async () => {
  const { host, account, run } = await setup();
  await run(enable(host.route, account.id));

  const result = await run(disable(host.route));

  expect(result.ok && result.value).toEqual({
    state: "off",
    connected: false,
    account: null,
    accountId: null,
    bindingGone: false,
  });
});

describe("binding with a passkey approval (apps/accounts/README.md, Binding step-up)", () => {
  const approvalOf = async (options: { readonly issuedAt?: string } = {}) => {
    const harness = await setup({ approval: true, ...options });
    const started = await harness.run(enable(harness.host.route, harness.account.id));

    if (!started.ok || started.value.pending === null) throw new Error("no approval asked");

    return { ...harness, step: started.value.step, pending: started.value.pending };
  };

  const hashOf = (pending: PendingBind) => new URL(pending.url).hash.slice("#bindHost=".length);

  test("an unapproved registration stops at Account Settings for this exact registration", async () => {
    const { step, pending, host } = await approvalOf();
    const registration = pending.signed.registration;

    expect(step).toMatchObject({ kind: "approve", login: "octocat" });
    expect(step.kind === "approve" && step.url).toBe(
      `${POLARIS_CLOUD_ACCOUNTS_URL}/account#bindHost=${createHash("sha256").update(registration).digest("hex")}`
    );
    expect(host.bound()).toBeNull();
  });

  test("once approved, the same signed registration binds and the Host turns on", async () => {
    const { cloud, host, pending, run } = await approvalOf();
    const finishing = run(finishEnable(host.route, pending, 5));

    // The first ask was `enable`'s; the second is this wait's, still unapproved.
    await cloud.askedTimes(2);
    cloud.approved.add(hashOf(pending));
    const result = await finishing;

    expect(result.ok && result.value.state).toBe("on");
    expect(cloud.posted).toEqual([JSON.parse(JSON.stringify(pending.signed))]);
    expect(host.prepared).toHaveLength(1);
    expect(host.bound()?.capability).toBe("cap-1");
  });

  test("cancelling stops the wait and binds nothing", async () => {
    const { cloud, host, pending, run } = await approvalOf();

    const result = await run(
      Effect.gen(function* () {
        const finishing = yield* Effect.forkDetach(finishEnable(host.route, pending));

        yield* Effect.promise(() => cloud.askedTimes(2));
        yield* Deferred.succeed(pending.cancelled, undefined);
        const cancelled = yield* Effect.exit(Fiber.join(finishing));

        // Every retry a wait still running would have made in the approval's five minutes.
        cloud.approved.add(hashOf(pending));
        yield* TestClock.adjust("4 minutes");

        return yield* cancelled;
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(result.ok ? null : result.error.code).toBe("ApprovalCancelled");
    expect(cloud.asked()).toBe(2);
    expect(host.bound()).toBeNull();
  });

  test("a registration past its five minutes stops as expired without asking again", async () => {
    const issuedAt = new Date(Date.now() - 6 * 60_000).toISOString();
    const { cloud, host, pending, run } = await approvalOf({ issuedAt });
    const asked = cloud.asked();

    const result = await run(finishEnable(host.route, pending, 5));

    expect(result.ok ? null : result.error).toEqual({
      code: "ApprovalExpired",
      message:
        "The passkey approval for @octocat wasn't given within five minutes. Turn Web App access on to try again.",
    });
    expect(cloud.asked()).toBe(asked);
    expect(host.bound()).toBeNull();
  });
});

test("a route the Account Server no longer recognises reads as binding gone", async () => {
  const { account, run } = await setup();
  const { viewOf } = await import("./route.ts");

  const status = new WebAppAccessStatus({
    state: "on",
    account: {
      issuer: POLARIS_CLOUD_ACCOUNTS_URL,
      personId: PersonId.make(account.personId),
      login: "octocat",
      name: "Octo Cat",
    },
    connected: false,
    issuerSeenAt: null,
    needsAttention: "binding-gone",
  });

  const result = await run(viewOf(status));

  expect(result.ok && result.value.bindingGone).toBe(true);
});

test("waiting for a passkey approval backs off from two seconds to ten, never a tight loop", () => {
  const delays = Array.from({ length: 12 }, (_, n) => approvalDelay(n));

  expect(delays[0]).toBe(2_000);
  expect(delays.every((d, n) => n === 0 || d >= (delays[n - 1] ?? 0))).toBe(true);
  expect(Math.max(...delays)).toBe(10_000);
});
