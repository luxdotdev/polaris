import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type HarnessKind, NotFound, SlashCommand } from "@polaris/protocol";
import { Deferred, Effect, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { HarnessRegistry, ServiceError } from "../services.ts";
import { SuggestedReplyPreference } from "../engine/suggestedReplyPreference.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { report } from "../suggestedReply/testing.ts";
import { Availability } from "./availability/Availability.ts";
import { makeBenchDriver } from "./bench/BenchDriver.ts";
import { commandLists, STALE_MS } from "./CommandLists.ts";
import { HarnessError, type HarnessDriver } from "./HarnessDriver.ts";

const withDrivers = (drivers: ReadonlyArray<HarnessDriver>) =>
  Layer.succeed(
    HarnessRegistry,
    HarnessRegistry.of({
      get: (kind) => {
        const driver = drivers.find((d) => d.kind === kind);

        return driver
          ? Effect.succeed(driver)
          : Effect.fail(new ServiceError({ service: "harness", message: `no ${kind} driver` }));
      },
      all: Effect.succeed(drivers),
    })
  );

const handlerFor = (drivers: ReadonlyArray<HarnessDriver>) =>
  Effect.runSync(commandLists.pipe(Effect.provide(withDrivers(drivers))));

const command = (name: string) =>
  new SlashCommand({
    name,
    sigil: "/",
    description: "",
    argumentHint: null,
    kind: "command",
    source: "user",
    plugin: null,
    run: "text",
    action: null,
    template: null,
  });

/** A Codex driver whose listing counts calls, names its answer by call, and can fail once. */
const counting = () => {
  const cwds: Array<string> = [];
  const state = { calls: 0, failNext: false, cwds };

  const driver: HarnessDriver = {
    ...makeBenchDriver("codex"),
    listCommands: (cwd) =>
      Effect.suspend(() => {
        state.calls++;
        state.cwds.push(cwd);

        if (state.failNext) {
          state.failNext = false;

          return Effect.fail(new HarnessError({ harness: "codex", message: "signed out" }));
        }

        return Effect.succeed([command(`v${state.calls}`)]);
      }),
  };

  return { driver, state };
};

/** What the driver listed; Polaris's own `/btw` has its tests below. */
const names = (result: { readonly commands: ReadonlyArray<SlashCommand> }) =>
  result.commands.filter((c) => c.action !== "aside").map((c) => c.name);

/** The handler as the Daemon builds it: with the Suggested Reply preference and the Harness report. */
const withFallbacks = (drivers: ReadonlyArray<HarnessDriver>, ready: ReadonlyArray<HarnessKind>) =>
  Effect.runSync(
    commandLists.pipe(
      Effect.provide(
        Layer.mergeAll(
          withDrivers(drivers),
          SuggestedReplyPreference.layer(join(tempDir("polaris-commands-"), "none.json")),
          Layer.succeed(Availability)(
            Availability.of({ get: () => Effect.succeed(report(...ready)), changes: Stream.empty })
          )
        )
      )
    )
  );

describe("/btw in harness.commands", () => {
  const listed = (result: { readonly commands: ReadonlyArray<SlashCommand> }) =>
    result.commands.filter((c) => c.name === "btw").map((c) => [c.run, c.action, c.argumentHint]);

  test("a Harness with its own runner lists it once, as Polaris's Aside, among the commands", async () => {
    const codex: HarnessDriver = {
      ...makeBenchDriver("codex"),
      listCommands: () => Effect.succeed([command("btw"), command("compact"), command("zed")]),
    };

    const result = await Effect.runPromise(
      handlerFor([codex])({ harness: "codex", cwd: "/repo", refresh: false })
    );

    expect(result.commands.map((c) => c.name)).toEqual(["btw", "compact", "zed"]);
    expect(listed(result)).toEqual([["polaris", "aside", "<question>"]]);
  });

  test("a Harness without one lists it only while a Suggested Reply fallback is ready", async () => {
    const opencode = makeBenchDriver("opencode");
    const ask = { harness: "opencode", cwd: "/repo", refresh: false };

    expect(listed(await Effect.runPromise(withFallbacks([opencode], ["claude"])(ask)))).toEqual([
      ["polaris", "aside", "<question>"],
    ]);
    expect(listed(await Effect.runPromise(withFallbacks([opencode], [])(ask)))).toEqual([]);
    // No preference or report to read: nothing says a fallback could answer.
    expect(listed(await Effect.runPromise(handlerFor([opencode])(ask)))).toEqual([]);
  });

  test("a caller served the cache alone is never offered it", async () => {
    const list = handlerFor([makeBenchDriver("codex")]);
    const ask = { harness: "codex", cwd: "/repo", refresh: false };

    expect(listed(await Effect.runPromise(list(ask)))).toHaveLength(1);
    expect(listed(await Effect.runPromise(list(ask, true)))).toEqual([]);
  });
});

describe("harness.commands", () => {
  test("answers with the driver's list for the directory", async () => {
    const result = await Effect.runPromise(
      handlerFor([makeBenchDriver("codex")])({ harness: "codex", cwd: "/repo", refresh: false })
    );

    expect(result).toMatchObject({ harness: "codex", cwd: "/repo" });
    expect(result.commands.map((c) => [c.name, c.run])).toEqual([
      ["bench-skill", "text"],
      ["btw", "polaris"],
      ["compact", "text"],
      ["model", "polaris"],
    ]);
  });

  test("an unknown Harness or one without a driver here is NotFound", async () => {
    const list = handlerFor([makeBenchDriver("codex")]);

    for (const harness of ["nope", "claude"]) {
      const error = await Effect.runPromise(
        list({ harness, cwd: "/repo", refresh: false }).pipe(Effect.flip)
      );

      expect(error).toBeInstanceOf(NotFound);
    }
  });

  test("a driver that lists nothing answers an empty list", async () => {
    const { listCommands: _none, ...silent } = makeBenchDriver("codex");

    const result = await Effect.runPromise(
      handlerFor([silent])({ harness: "codex", cwd: "/repo", refresh: false })
    );

    expect(names(result)).toEqual([]);
  });

  test("cached per directory; refresh reads again; a failure isn't cached", async () => {
    const { driver, state } = counting();
    const list = handlerFor([driver]);

    const ask = (cwd: string, refresh = false) =>
      Effect.runPromise(list({ harness: "codex", cwd, refresh }));

    state.failNext = true;

    const failed = await Effect.runPromise(
      list({ harness: "codex", cwd: "/a", refresh: false }).pipe(Effect.flip)
    );

    expect(failed).toMatchObject({ message: "signed out" });

    expect(names(await ask("/a"))).toEqual(["v2"]);
    expect(names(await ask("/a"))).toEqual(["v2"]);
    expect(names(await ask("/b"))).toEqual(["v3"]);
    expect(names(await ask("/a", true))).toEqual(["v4"]);
    expect(state.calls).toBe(4);
    expect(state.cwds).toEqual(["/a", "/a", "/b", "/a"]);
  });

  test("a stale answer is served while it is read again in the background, once", async () => {
    const refreshStarted = Deferred.makeUnsafe<void>();
    const releaseRefresh = Deferred.makeUnsafe<void>();
    const refreshDone = Deferred.makeUnsafe<void>();
    let calls = 0;

    const driver: HarnessDriver = {
      ...makeBenchDriver("codex"),
      listCommands: () =>
        Effect.gen(function* () {
          const call = ++calls;

          if (call === 2) {
            yield* Deferred.succeed(refreshStarted, undefined);
            yield* Deferred.await(releaseRefresh);
            yield* Deferred.succeed(refreshDone, undefined);
          }

          return [command(`v${call}`)];
        }),
    };

    const list = handlerFor([driver]);
    const ask = list({ harness: "codex", cwd: "/a", refresh: false }).pipe(Effect.map(names));

    const seen = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* ask;
        yield* TestClock.adjust(STALE_MS + 1);
        const stale = yield* ask;
        yield* Deferred.await(refreshStarted);
        const again = yield* ask;
        yield* Deferred.succeed(releaseRefresh, undefined);
        yield* Deferred.await(refreshDone);
        yield* Effect.yieldNow;
        const fresh = yield* ask;

        return [first, stale, again, fresh];
      }).pipe(Effect.provide(TestClock.layer()))
    );

    expect(seen).toEqual([["v1"], ["v1"], ["v1"], ["v2"]]);
    expect(calls).toBe(2);
  });
});
