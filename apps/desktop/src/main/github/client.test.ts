import { expect, test } from "bun:test";
import { Effect, Exit, Fiber, Schema } from "effect";
import { SecureStorage } from "../secure/index.ts";
import type { HostAccess } from "./accounts.ts";
import { newBudget } from "./budget.ts";
import { newClient } from "./client.ts";
import { newCredentials } from "./credentials.ts";
import { openStore, type TokenPair } from "./store.ts";
import { newTransport } from "./transport.ts";

const hostAccess = (host: string): HostAccess => ({
  host,
  clientId: "Iv1.test",
  endpoints: {
    web: `https://${host}`,
    api: `https://${host}/api/v3`,
    graphql: `https://${host}/api/graphql`,
  },
});

const pair = (accessToken: string): TokenPair => ({
  accessToken,
  refreshToken: `${accessToken}-refresh`,
  expiresAt: null,
  refreshExpiresAt: null,
});

test("a call held open across its account's removal never carries the next account's token (V-239)", async () => {
  const hosts = new Map([[-1, hostAccess("ghe-a.test")]]);
  const sent: Array<string> = [];
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  const fetch = async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get("authorization") ?? "";

    sent.push(`${new URL(url).host} <- ${auth.replace(/^\S+\s+/, "")}`);

    if (sent.length === 1) {
      held.resolve();
      await release.promise;

      return new Response('{"message":"Bad credentials"}', { status: 401 });
    }

    return new Response("{}", { status: 200 });
  };

  const storage = Effect.runSync(
    Effect.provide(
      Effect.gen(function* () {
        return yield* SecureStorage;
      }),
      SecureStorage.memory
    )
  );

  const store = openStore({ dir: "/nonexistent/github", storage });
  const transport = newTransport({ fetch, budget: newBudget(() => 0), now: () => 0 });

  const accessOf = (accountId: number) => {
    const access = hosts.get(accountId);

    return access === undefined ? Effect.die("no such account") : Effect.succeed(access);
  };

  const credentials = newCredentials({ store, transport, signedOut: () => Effect.void, accessOf });
  const client = newClient(transport, credentials, { accessOf });

  const exit = await Effect.runPromise(
    Effect.gen(function* () {
      yield* credentials.put(-1, pair("TOKEN-A"));

      const call = yield* Effect.forkChild(
        Effect.exit(
          client.rest(-1, Schema.Unknown, { method: "GET", path: "/user", etag: null, body: null })
        )
      );

      yield* Effect.promise(() => held.promise);
      // Removed, and a sign-in on another host takes the same id.
      yield* credentials.forget(-1);
      hosts.set(-1, hostAccess("ghe-b.test"));
      yield* credentials.put(-1, pair("TOKEN-B"));
      release.resolve();

      return yield* Fiber.join(call);
    })
  );

  expect(sent).toEqual(["ghe-a.test <- TOKEN-A"]);
  expect(Exit.isFailure(exit)).toBe(true);
});
