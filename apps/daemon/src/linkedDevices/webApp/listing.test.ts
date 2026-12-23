import { afterEach, expect, setSystemTime, test } from "bun:test";
import { Effect, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { listingFixture, settle } from "./listing.testing.ts";
import { webAppStore } from "./store.ts";

afterEach(() => {
  setSystemTime();
});

const run = <E>(effect: Effect.Effect<void, E, Scope.Scope>) =>
  Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(TestClock.layer())));

test("enable repairs a relay change after prepare, retrying a 503 without another change", async () => {
  const { db, build, enable, state, puts, listings } = listingFixture();
  using _database = db;
  await run(
    Effect.gen(function* () {
      const route = yield* build;

      const change = Effect.gen(function* () {
        state.relay = "wss://second.test";
        state.put = 503;
        yield* route.relayChanged;
      });

      expect(yield* enable(route, "one", change)).toMatchObject({ state: "on", connected: true });
      yield* settle;
      expect(listings.get("one")?.relay).toBe("wss://first.test");
      state.put = 204;
      yield* TestClock.adjust(999);
      expect(puts).toHaveLength(1);
      yield* TestClock.adjust(1);
      yield* settle;
      expect(listings.get("one")?.relay).toBe(state.relay);
      yield* TestClock.adjust(120000);
      expect(puts).toHaveLength(2);
    })
  );
});

test("a relay change retries a 503 with a fresh signature; replacing and disabling cancel retries", async () => {
  const { db, build, enable, state, puts, listings, signals } = listingFixture();
  using _database = db;
  await run(
    Effect.gen(function* () {
      const route = yield* build;
      yield* enable(route, "one");
      yield* settle;
      state.relay = "wss://next.test";
      state.put = 503;
      yield* route.relayChanged;
      yield* settle;
      expect(puts).toHaveLength(2);
      expect(listings.get("one")?.relay).toBe("wss://first.test");
      state.put = 204;
      // The registration is signed with the wall clock's time.
      setSystemTime(new Date(Date.now() + 1000));
      yield* TestClock.adjust(1000);
      yield* settle;
      expect(listings.get("one")?.relay).toBe(state.relay);
      expect(puts[2]?.sig).not.toBe(puts[1]?.sig);
      state.put = 503;
      yield* route.relayChanged;
      yield* settle;
      state.put = 204;
      yield* enable(route, "two");
      yield* settle;
      yield* TestClock.adjust(60000);
      expect(puts).toHaveLength(5);
      state.put = 503;
      yield* route.relayChanged;
      yield* settle;
      yield* route.disable;
      yield* TestClock.adjust(60000);
      expect(puts).toHaveLength(6);
      expect(signals.filter((signal) => signal.aborted)).toHaveLength(6);
    })
  );
});

test("failed secret cleanup cannot roll back a committed switch or repeat the DELETE", async () => {
  const { db, build, enable, state, calls, listings } = listingFixture();
  using _database = db;
  await run(
    Effect.gen(function* () {
      const route = yield* build;
      yield* enable(route, "one");
      state.failSecret = true;
      expect((yield* enable(route, "two")).account?.login).toBe("two");
      yield* settle;
      expect([...listings.keys()]).toEqual(["two"]);
      expect(
        webAppStore(db)
          .removals()
          .map((r) => r.hostId)
      ).toEqual([null]);
      state.failSecret = false;
      yield* TestClock.adjust(60000);
      expect(webAppStore(db).removals()).toEqual([]);
      expect(calls.filter((call) => call.startsWith("DELETE"))).toEqual([
        "DELETE /v1/hosts/host-1 Capability token-1",
      ]);
      expect((yield* route.status).account?.login).toBe("two");
    })
  );
});

test("offline disable survives restart; prepare must remove the old listing before a create-only POST", async () => {
  const { db, build, enable, state, calls, listings } = listingFixture();
  using _database = db;
  await run(
    Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const route = yield* build;
          yield* enable(route, "one");
          state.remove = 503;
          expect((yield* route.disable).state).toBe("off");
          yield* settle;
          expect(listings.has("one")).toBe(true);
        })
      );
      calls.length = 0;
      const restored = yield* build;
      yield* settle;
      expect((yield* Effect.flip(enable(restored, "one"))).message).toContain(
        "remove the old listing"
      );
      expect(calls).toEqual(Array<string>(2).fill("DELETE /v1/hosts/host-1 Capability token-1"));
      state.remove = 204;
      yield* enable(restored, "one");
      yield* TestClock.adjust(60000);
      expect(listings.get("one")?.auth).toBe("Capability token-2");
      expect(calls.slice(2, 4)).toEqual([
        "DELETE /v1/hosts/host-1 Capability token-1",
        "POST /v1/hosts null",
      ]);
      expect(calls.slice(4).some((call) => call.includes("token-1"))).toBe(false);
    })
  );
});

test("disable returns while DELETE is in flight and a concurrent prepare waits for that removal", async () => {
  const { db, build, enable, state, calls, listings } = listingFixture();
  using _database = db;
  await run(
    Effect.gen(function* () {
      const route = yield* build;
      yield* enable(route, "one");
      const gate = Promise.withResolvers<void>();
      state.hold = gate.promise;
      const disable = yield* Effect.forkChild(route.disable);
      yield* settle;
      const pending = yield* Effect.forkChild(enable(route, "one"));
      yield* settle;
      const returned = disable.pollUnsafe() !== undefined;
      const posts = calls.filter((call) => call.startsWith("POST")).length;
      gate.resolve();
      expect(returned).toBe(true);
      expect(posts).toBe(1);
      yield* Fiber.join(pending);
      expect(listings.get("one")?.auth).toBe("Capability token-2");
      expect(calls.filter((call) => call.startsWith("DELETE"))).toHaveLength(1);
    })
  );
});

test("an offline switch followed by disable keeps both removals separate across a restart", async () => {
  const { db, build, enable, state, calls, listings } = listingFixture();
  using _database = db;
  await run(
    Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          const route = yield* build;
          yield* enable(route, "one");
          state.remove = 503;
          yield* enable(route, "two");
          yield* route.disable;
          yield* settle;
          expect([...listings.keys()]).toEqual(["one", "two"]);
        })
      );
      calls.length = 0;
      state.remove = 204;
      const restored = yield* build;
      yield* enable(restored, "one");
      expect(calls.slice(0, 2).sort()).toEqual([
        "DELETE /v1/hosts/host-1 Capability token-1",
        "DELETE /v1/hosts/host-1 Capability token-2",
      ]);
      expect([...listings.keys()]).toEqual(["one"]);
      expect(listings.get("one")?.auth).toBe("Capability token-3");
    })
  );
});

test.each([204, 401, 404])(
  "a pending DELETE resumes against the original Host ID and stops at %i without polling",
  async (result) => {
    const { db, build, enable, state, calls } = listingFixture();
    using _database = db;
    await run(
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const route = yield* build;
            yield* enable(route, "one");
            state.remove = 503;
            yield* route.disable;
            yield* settle;
          })
        );
        state.hostId = "host-2";
        calls.length = 0;
        yield* build;
        yield* settle;
        state.remove = result;
        yield* TestClock.adjust(999);
        expect(calls).toEqual(["DELETE /v1/hosts/host-1 Capability token-1"]);
        yield* TestClock.adjust(1);
        yield* settle;
        expect(webAppStore(db).removals()).toEqual([]);
        yield* TestClock.adjust(120000);
        expect(calls).toEqual(Array<string>(2).fill("DELETE /v1/hosts/host-1 Capability token-1"));
      })
    );
  }
);
