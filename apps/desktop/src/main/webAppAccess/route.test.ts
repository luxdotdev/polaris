import { describe, expect, test } from "bun:test";
import { Accounts, memoryAccountStore } from "@polaris/client/accounts";
import { fakeAccountServer } from "@polaris/client/accounts/testing";
import {
  POLARIS_CLOUD_ACCOUNTS_URL,
  WebAppAccessError,
  WebAppAccessStatus,
  type WebAppAccount,
} from "@polaris/protocol";
import { Effect, ManagedRuntime, Redacted } from "effect";
import type { IpcError } from "../../shared/api.ts";
import { toIpcError } from "../hosts.ts";
import { disable, enable, type WebAppHost } from "./route.ts";

const sig = "s".repeat(86);

const relayKey = "k".repeat(43);

/** A Host's route as the Daemon keeps it: off until enabled with an Account and a capability. */
const fakeHost = (options: { readonly refusesEnable?: boolean } = {}) => {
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
          registration: JSON.stringify({ hostId: "host-1", issuer, personId }),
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
const accountServer = (options: { readonly passkey?: boolean } = {}) => {
  const server = fakeAccountServer(POLARIS_CLOUD_ACCOUNTS_URL);
  const hosts = new Map<string, string>();
  const posted: Array<unknown> = [];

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

    posted.push(await new Request(url, init).json());
    const hostCapability = `cap-${posted.length}`;
    hosts.set("host-1", hostCapability);

    return Response.json({ hostId: "host-1", hostCapability });
  };

  return { server, fetch, hosts, posted };
};

/** The Account Server's tagged refusal body, as it sends it on the wire. */
const refusal = (tag: string, status: number) =>
  Response.json(Object.fromEntries([["_tag", tag]]), { status });

const setup = async (
  options: { readonly passkey?: boolean; readonly refusesEnable?: boolean } = {}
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

  return { cloud, host, account, run };
};

describe("turning Web App access on", () => {
  test("the Host's signed registration is bound with the session, and its capability reaches the Host", async () => {
    const { cloud, host, account, run } = await setup();

    const result = await run(enable(host.route, account.id));

    expect(host.prepared).toEqual([
      { issuer: POLARIS_CLOUD_ACCOUNTS_URL, personId: account.personId },
    ]);
    expect(cloud.posted).toMatchObject([{ key: relayKey, sig }]);
    expect(JSON.stringify(cloud.posted)).toContain("host-1");
    expect(host.bound()?.capability).toBe("cap-1");
    expect(host.bound()?.account.login).toBe("octocat");
    expect(result.ok && result.value).toEqual({
      state: "on",
      connected: true,
      account: {
        issuer: POLARIS_CLOUD_ACCOUNTS_URL,
        personId: account.personId,
        login: "octocat",
        serverLabel: "Polaris Cloud",
      },
      accountId: account.id,
    });
  });

  test("an Account without a passkey is refused as PasskeyRequired, and the Host stays off", async () => {
    const { host, account, run } = await setup({ passkey: false });

    const result = await run(enable(host.route, account.id));

    expect(result.ok ? null : result.error).toEqual({
      code: "PasskeyRequired",
      message: "Add a passkey to @octocat in Account Settings first.",
    });
    expect(host.bound()).toBeNull();
  });

  test("a refused enable leaves no listing and the same Host can retry", async () => {
    const options = { refusesEnable: true };
    const { cloud, host, account, run } = await setup(options);

    const result = await run(enable(host.route, account.id));

    expect(result.ok ? null : result.error.message).toBe("Turn on the relay");
    expect(cloud.hosts.size).toBe(0);

    options.refusesEnable = false;
    const retry = await run(enable(host.route, account.id));

    expect(retry.ok && retry.value.state).toBe("on");
    expect(host.bound()?.capability).toBe(cloud.hosts.get("host-1"));
  });

  test("an Account not signed in here can't turn it on, and nothing is bound", async () => {
    const { cloud, host, run } = await setup();

    const result = await run(enable(host.route, "someone-else"));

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
  });
});
