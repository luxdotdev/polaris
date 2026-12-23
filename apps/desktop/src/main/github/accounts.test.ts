import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Effect, Exit, Fiber, SubscriptionRef } from "effect";
import { testSealer } from "../secure/secure.testing.ts";
import { harness, signIn, signInQuietly, until } from "./github.testing.ts";
import { GitHub } from "./index.ts";

const polls = (h: ReturnType<typeof harness>) =>
  h.fake.requests.filter((r) => r.name === "/login/oauth/access_token").length;

/** The device flow's next wait: any sleep but the poll loop's minute. */
const nextWait = (h: ReturnType<typeof harness>) => h.asleep((ms) => ms !== 60_000);

const harnesses: Array<ReturnType<typeof harness>> = [];

const open = (options: Parameters<typeof harness>[0] = {}) => {
  const h = harness(options);

  harnesses.push(h);

  return h;
};

afterEach(() => {
  for (const h of harnesses.splice(0)) h.cleanup();
});

describe("signing in with the device flow", () => {
  test("stores the account, with its tokens sealed", async () => {
    const h = open();
    const view = await h.run(signIn(h, "mona"));

    expect(view.accounts).toMatchObject([
      { id: 1001, login: "mona", state: "ok", missingScopes: [] },
    ]);
    expect(view.manageUrl).toBe(
      "https://github.test/settings/connections/applications/Ov23lix8h2ldBZFwXqek"
    );

    const sealed = readFileSync(h.tokenPath(1001), "utf8");

    expect(sealed).not.toContain("gho_");
    expect(readFileSync(join(h.dir, "accounts.json"), "utf8")).not.toContain("gho_");
  });

  test("keeps polling while pending", async () => {
    const h = open();

    await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;
        const started = yield* gh.startSignIn();

        for (const polled of [1, 2]) {
          expect(yield* nextWait(h)).toBe(5000);
          yield* h.advance(5000);
          yield* nextWait(h);
          expect(polls(h)).toBe(polled);
        }

        h.fake.approveDevice(started.userCode, "hubot");
        yield* h.advance(5000);
        yield* until(gh.accounts, (v) => v.accounts.length === 1);
      })
    );

    expect(polls(h)).toBe(3);
  });

  test("a slow_down answer adds five seconds before the next poll", async () => {
    const h = open();

    await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;
        const started = yield* gh.startSignIn();

        h.network.answer = () => {
          h.network.answer = null;

          return Response.json({ error: "slow_down" });
        };

        yield* nextWait(h);
        yield* h.advance(5000);
        expect(yield* nextWait(h)).toBe(10_000);

        h.fake.approveDevice(started.userCode, "mona");
        yield* h.advance(10_000);
        yield* until(gh.accounts, (v) => v.accounts.length === 1);
      })
    );
  });

  test("a denied code fails the sign-in and stores nothing", async () => {
    const h = open();

    const view = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;
        const started = yield* gh.startSignIn();

        h.fake.denyDevice(started.userCode);
        yield* h.advance(5000);

        return yield* until(gh.accounts, (v) => v.signIn?.state === "failed");
      })
    );

    expect(view.signIn?.failure).toBe("denied");
    expect(view.accounts).toEqual([]);
  });

  test("is refused when tokens can't be stored safely", async () => {
    const h = open({ sealer: testSealer("plaintext-backend") });
    const exit = await h.run(Effect.exit(GitHub.use((gh) => gh.startSignIn())));

    expect(Exit.isFailure(exit)).toBe(true);
    expect(h.fake.requests).toEqual([]);
  });

  test("a Keychain that refuses the token fails as keychain, not network", async () => {
    const refusing = { ...testSealer(), seal: () => Promise.reject(new Error("-25308")) };
    const h = open({ sealer: refusing });

    const view = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;
        const started = yield* gh.startSignIn();

        h.fake.approveDevice(started.userCode, "mona");
        yield* h.advance(5000);

        return yield* until(gh.accounts, (v) => v.signIn?.state === "failed");
      })
    );

    expect(view.signIn?.failure).toBe("keychain");
    expect(view.accounts).toEqual([]);
  });

  test("several accounts keep their order; removing one forgets its tokens", async () => {
    const h = open();

    const view = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* signIn(h, "mona");
        yield* signIn(h, "hubot");
        yield* gh.reorderAccounts([2002, 1001]);
        yield* gh.removeAccount(1001);

        return yield* until(gh.accounts, (v) => v.accounts.length === 1);
      })
    );

    expect(view.accounts.map((a) => a.login)).toEqual(["hubot"]);
    expect(readdirSync(dirname(h.tokenPath(0)))).toEqual(["2002.bin"]);
  });
});

describe("removal that can't delete the tokens (V-238)", () => {
  test("fails and keeps the account until its sealed tokens are gone", async () => {
    const h = open();
    const tokens = dirname(h.tokenPath(1001));

    const failed = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* signIn(h, "mona");
        chmodSync(tokens, 0o500);

        const exit = yield* Effect.exit(gh.removeAccount(1001));

        chmodSync(tokens, 0o700);

        return { exit, view: yield* SubscriptionRef.get(gh.accounts) };
      })
    );

    expect(Exit.isFailure(failed.exit)).toBe(true);
    expect(failed.view.accounts.map((a) => a.login)).toEqual(["mona"]);
    expect(existsSync(h.tokenPath(1001))).toBe(true);

    const view = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* gh.removeAccount(1001);

        return yield* SubscriptionRef.get(gh.accounts);
      })
    );

    expect(view.accounts).toEqual([]);
    expect(existsSync(h.tokenPath(1001))).toBe(false);
  });

  test("a sign-in whose account record can't be written leaves no tokens behind", async () => {
    const h = open();

    // A directory where `accounts.json.part` goes: the record write fails.
    mkdirSync(join(h.dir, "accounts.json.part"));

    const view = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;
        const started = yield* gh.startSignIn();

        h.fake.approveDevice(started.userCode, "mona");
        yield* h.advance(5000);

        return yield* until(gh.accounts, (v) => v.signIn?.state === "failed");
      })
    );

    expect(view.signIn?.failure).toBe("keychain");
    expect(existsSync(h.tokenPath(1001))).toBe(false);
  });
});

describe("tokens", () => {
  test("a 401 refreshes once, even for calls made at the same time", async () => {
    const h = open();

    const { exits, before } = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* signInQuietly(h, "mona");
        h.fake.expireAccessTokens();

        const before = polls(h);
        const { promise, resolve } = Promise.withResolvers<void>();

        const search = Effect.exit(
          gh.searchReviewers({ repo: { owner: "acme", name: "widgets" }, number: 42 }, "")
        );

        h.network.hold = promise;
        const calls = yield* Effect.forkChild(Effect.all([search, search], { concurrency: 2 }));

        yield* h.requestsHeld(2);
        h.network.hold = null;
        resolve();

        return { exits: yield* Fiber.join(calls), before };
      })
    );

    expect(exits.map(Exit.isSuccess)).toEqual([true, true]);
    expect(h.fake.requests.filter((r) => r.status === 401).length).toBe(2);
    expect(polls(h) - before).toBe(1);
  });

  test("refreshes ahead of the 8-hour expiry", async () => {
    const h = open();

    await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* signIn(h, "mona");
        yield* h.advance(7.75 * 60 * 60 * 1000);
        yield* gh.detail({ repo: { owner: "acme", name: "widgets" }, number: 42 });
      })
    );

    const refreshes = h.fake.requests.filter((r) => r.name === "/login/oauth/access_token");
    const unauthorized = h.fake.requests.filter((r) => r.status === 401);

    expect(refreshes.length).toBe(2);
    expect(unauthorized).toEqual([]);
  });

  test("a revoked grant signs the account out instead of retrying", async () => {
    const h = open();

    const view = await h.run(
      Effect.gen(function* () {
        const gh = yield* GitHub;

        yield* signIn(h, "mona");
        h.fake.revoke("mona");
        yield* Effect.exit(gh.detail({ repo: { owner: "acme", name: "widgets" }, number: 42 }));

        return yield* until(gh.accounts, (v) => v.accounts[0]?.state === "signed-out");
      })
    );

    expect(view.accounts[0]?.login).toBe("mona");
  });

  test("survive a restart: a second app reads the sealed tokens", async () => {
    const first = open();

    await first.run(signIn(first, "mona"));

    const second = open({ dir: first.dir, sharedFake: first.fake });

    const detail = await second.run(
      GitHub.use((gh) => gh.detail({ repo: { owner: "acme", name: "widgets" }, number: 42 }))
    );

    expect(detail.number).toBe(42);
  });

  test("survive the upgrade to SecureStorage: tokens sealed under github/tokens are adopted", async () => {
    const first = open();

    await first.run(signIn(first, "mona"));

    // Puts the record back where (and as) the app sealed it before SecureStorage.
    const legacy = join(first.dir, "tokens");

    mkdirSync(legacy, { recursive: true });
    renameSync(first.tokenPath(1001), join(legacy, "1001.bin"));
    rmSync(dirname(first.tokenPath(1001)), { recursive: true });

    const second = open({ dir: first.dir, sharedFake: first.fake });

    const view = await second.run(GitHub.use((gh) => SubscriptionRef.get(gh.accounts)));

    expect(view.accounts).toMatchObject([{ id: 1001, login: "mona", state: "ok" }]);

    const detail = await second.run(
      GitHub.use((gh) => gh.detail({ repo: { owner: "acme", name: "widgets" }, number: 42 }))
    );

    expect(detail.number).toBe(42);
    expect(existsSync(second.tokenPath(1001))).toBe(true);
    expect(existsSync(legacy)).toBe(false);
  });
});
