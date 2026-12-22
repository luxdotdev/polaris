import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Exit, Fiber } from "effect";
import { harness, type Network, signIn, until } from "./github.testing.ts";
import { GitHub } from "./index.ts";

const harnesses: Array<ReturnType<typeof harness>> = [];

const open = (options: Parameters<typeof harness>[0] = {}) => {
  const h = harness(options);

  harnesses.push(h);

  return h;
};

afterEach(() => {
  for (const h of harnesses.splice(0)) h.cleanup();
});

const PULL = { repo: { owner: "acme", name: "widgets" }, number: 42 };

const DAY_MS = 24 * 60 * 60 * 1000;

const unreachable: ReadonlyArray<[string, (network: Network) => void]> = [
  ["no network", (n) => void (n.down = new Error("net::ERR_INTERNET_DISCONNECTED"))],
  [
    "a captive portal's page",
    (n) =>
      void (n.answer = () =>
        new Response("<html>Accept the terms to continue</html>", {
          status: 200,
          headers: { "content-type": "text/html" },
        })),
  ],
  ["a 503", (n) => void (n.answer = () => new Response("unavailable", { status: 503 }))],
];

const refreshes = (h: ReturnType<typeof harness>) =>
  h.fake.requests.filter((r) => r.name === "/login/oauth/access_token").length;

/** Marks the only account signed out, as a refresh that never reached GitHub did before ENG-372. */
const signOutOnDisk = (dir: string) => {
  const path = join(dir, "accounts.json");
  const signedIn = readFileSync(path, "utf8");
  const signedOut = signedIn.replace(/"signedOut":\s*false/, '"signedOut": true');

  if (signedOut === signedIn) throw new Error("no signed-in account in accounts.json");
  writeFileSync(path, signedOut);
};

describe("a refresh that can't reach GitHub", () => {
  test.each(unreachable)(
    "%s leaves the account signed in, and the next call once GitHub answers refreshes",
    async (_name, cut) => {
      const h = open();

      const result = await h.run(
        Effect.gen(function* () {
          const gh = yield* GitHub;

          yield* signIn(h, "mona");
          cut(h.network);
          yield* h.advance(DAY_MS);

          const offline = yield* Effect.exit(gh.detail(PULL));
          const during = yield* until(gh.accounts, () => true);

          h.network.down = null;
          h.network.answer = null;

          const detail = yield* gh.detail(PULL);

          return { offline, during, detail };
        })
      );

      expect(Exit.isFailure(result.offline)).toBe(true);
      expect(result.during.accounts[0]?.state).toBe("ok");
      expect(result.detail.number).toBe(42);
    }
  );
});

describe("a signed-out account whose refresh token still works", () => {
  test("comes back on the next poll, without the device flow", async () => {
    const first = open();

    await first.run(signIn(first, "mona"));

    signOutOnDisk(first.dir);

    const before = refreshes(first);
    const second = open({ dir: first.dir, sharedFake: first.fake });

    const view = await second.run(
      GitHub.use((gh) => until(gh.accounts, (v) => v.accounts[0]?.state === "ok"))
    );

    expect(view.accounts.map((a) => a.login)).toEqual(["mona"]);
    expect(refreshes(first) - before).toBe(1);
  });

  test("one GitHub refuses is signed out with its tokens dropped, and not tried again", async () => {
    const h = open();

    const tried = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* signIn(h, "mona");
        h.fake.revoke("mona");
        yield* Effect.exit(gh.detail(PULL));
        yield* until(gh.accounts, (v) => v.accounts[0]?.state === "signed-out");

        const before = refreshes(h);

        yield* h.quiet;
        yield* h.advance(DAY_MS);
        // The day's polls have run once the loop waits for its next one.
        yield* h.quiet;

        return refreshes(h) - before;
      })
    );

    expect(existsSync(h.tokenPath(1001))).toBe(false);
    expect(tried).toBe(0);
  });

  test("removed while its refresh is in flight, keeps no tokens", async () => {
    const first = open();

    await first.run(signIn(first, "mona"));

    signOutOnDisk(first.dir);

    const second = open({ dir: first.dir, sharedFake: first.fake });
    const before = refreshes(first);
    const { promise: hold, resolve: release } = Promise.withResolvers<void>();

    second.network.hold = hold;

    await second.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* second.requestsHeld(1);
        const removal = yield* Effect.forkChild(gh.removeAccount(1001), { startImmediately: true });

        // A removal that didn't wait for the refresh ends here; one that does waits for `release`.
        yield* Effect.raceFirst(
          Fiber.await(removal),
          Effect.promise(() => Bun.sleep(50))
        );
        second.network.hold = null;
        release();
        yield* Fiber.join(removal);

        // The poll that held the refresh is over, and with it any write of the new tokens.
        yield* second.quiet;
        expect(refreshes(first) - before).toBe(1);
      })
    );

    expect(existsSync(second.tokenPath(1001))).toBe(false);
  });
});
