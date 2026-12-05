/**
 * Handler for `harness.commands`: a Harness's Skills and Slash Commands in a
 * directory, read through its driver and cached per Harness and directory.
 * Nothing runs at idle: an answer older than `STALE_MS` is served as is and
 * read again in the background, and `refresh` reads again before answering.
 * Concurrent askers share one listing; a failed listing is never cached.
 * `/btw` is added to each answer while an Aside can be answered (ADR 0125), outside the cache.
 */
import {
  type HarnessKind,
  HarnessCommands,
  HarnessUnavailable,
  isKnownHarness,
  type ListHarnessCommands,
  NotFound,
} from "@polaris/protocol";
import { Clock, Effect, Option } from "effect";
import { withAsideCommand } from "../aside/command.ts";
import { asideAvailable } from "../aside/rules.ts";
import { SuggestedReplyPreference } from "../engine/suggestedReplyPreference.ts";
import { HarnessRegistry } from "../services.ts";
import { isInlineHarness } from "../suggestedReply/rules.ts";
import { Availability } from "./availability/Availability.ts";

export const STALE_MS = 60_000;

/** The answer to a caller without user access when nothing is cached yet. */
export const notListed = (harness: HarnessKind) =>
  new HarnessUnavailable({
    harness,
    message: "Not listed yet; a Desktop App this Host has enrolled asks the Harness",
  });

type Listing = Effect.Effect<HarnessCommands, NotFound | HarnessUnavailable>;

/** Lets a listing's failure handler find the entry made for it. */
interface Slot {
  entry: Entry | null;
}

interface Entry {
  readonly listing: Listing;
  readonly at: number;
  revalidating: boolean;
}

type Payload = typeof ListHarnessCommands.payloadSchema.Type;

const fetchCommands = (harness: HarnessKind, cwd: string) =>
  Effect.gen(function* () {
    const registry = yield* HarnessRegistry;

    const driver = yield* registry
      .get(harness)
      .pipe(Effect.mapError(() => new NotFound({ what: "harness", id: harness })));

    const commands = yield* (driver.listCommands?.(cwd) ?? Effect.succeed([])).pipe(
      Effect.mapError((error) => new HarnessUnavailable({ harness, message: error.message }))
    );

    return new HarnessCommands({
      harness,
      cwd,
      commands: [...commands],
      fetchedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    });
  });

/** `harness.commands` with its cache. */
export const commandLists = Effect.gen(function* () {
  const registry = yield* HarnessRegistry;
  const preference = yield* Effect.serviceOption(SuggestedReplyPreference);
  const availability = yield* Effect.serviceOption(Availability);
  const cache = new Map<string, Entry>();

  /** Whether a session on `harness` can ask an Aside now: its own runner, or a ready fallback. */
  const asides = (harness: HarnessKind) =>
    isInlineHarness(harness)
      ? Effect.succeed(true)
      : Option.isNone(preference) || Option.isNone(availability)
        ? Effect.succeed(false)
        : Effect.zipWith(
            preference.value.current,
            availability.value.get("when-stale"),
            (settings, report) => asideAvailable(harness, settings, report)
          );

  const withAside = (listing: HarnessCommands, mayAsk: boolean) =>
    Effect.map(
      mayAsk ? asides(listing.harness) : Effect.succeed(false),
      (available) =>
        new HarnessCommands({
          harness: listing.harness,
          cwd: listing.cwd,
          commands: [...withAsideCommand(listing.commands, available)],
          fetchedAt: listing.fetchedAt,
        })
    );

  const read = (harness: HarnessKind, cwd: string) =>
    fetchCommands(harness, cwd).pipe(Effect.provideService(HarnessRegistry, registry));

  const fresh = (key: string, harness: HarnessKind, cwd: string) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      const mine: Slot = { entry: null };

      const once = yield* Effect.cached(
        read(harness, cwd).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              if (cache.get(key) === mine.entry) cache.delete(key);
            })
          )
        )
      );

      mine.entry = { listing: once, at, revalidating: false };
      cache.set(key, mine.entry);

      return once;
    });

  /** Re-reads a stale entry once in the background; the old answer stays until it lands. */
  const revalidate = (key: string, entry: Entry, harness: HarnessKind, cwd: string) =>
    Effect.gen(function* () {
      if (entry.revalidating) return;
      entry.revalidating = true;

      yield* read(harness, cwd).pipe(
        Effect.flatMap((result) =>
          Effect.map(Clock.currentTimeMillis, (at) => {
            cache.set(key, { listing: Effect.succeed(result), at, revalidating: false });
          })
        ),
        Effect.ignore,
        Effect.ensuring(
          Effect.sync(() => {
            entry.revalidating = false;
          })
        ),
        Effect.forkDetach
      );
    });

  /** `cacheOnly`: asking a Harness may start its program, so the answer is only what is cached. */
  return Effect.fn("harness.commands")(function* (
    { harness, cwd, refresh }: Payload,
    cacheOnly = false
  ) {
    if (!isKnownHarness(harness)) return yield* new NotFound({ what: "harness", id: harness });
    const key = `${harness}\u0000${cwd}`;
    const entry = refresh && !cacheOnly ? undefined : cache.get(key);

    if (entry === undefined)
      return cacheOnly
        ? yield* notListed(harness)
        : yield* withAside(yield* yield* fresh(key, harness, cwd), true);

    if (!cacheOnly && (yield* Clock.currentTimeMillis) - entry.at > STALE_MS)
      yield* revalidate(key, entry, harness, cwd);

    // A caller without user access can't ask an Aside, so its answer lists none.
    return yield* withAside(yield* entry.listing, !cacheOnly);
  });
});
