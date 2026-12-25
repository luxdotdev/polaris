/** The directory each command was sent to, resolved as it starts and kept to its end (ADR 0011). */
import { realpath } from "node:fs/promises";
import { isAbsolute, normalize, relative } from "node:path";
import { type SessionId, TurnItem } from "@polaris/protocol";
import { Effect } from "effect";

type Command = Extract<TurnItem, { readonly _tag: "CommandExecution" }>;

interface Place {
  readonly cwd: string;
  /** Null when it isn't known. */
  readonly realCwd: string | null;
  /** False while its Harness hasn't said where it was sent, so a later update may. */
  readonly said: boolean;
  readonly ended: boolean;
}

/** Commands and launches are forgotten past this many; one forgotten ran somewhere unknown. */
const MAX_KEPT = 1024;

const keep = <A>(map: Map<string, A>, key: string, value: A) => {
  map.delete(key);
  map.set(key, value);

  if (map.size > MAX_KEPT) map.delete(map.keys().next().value!);
};

const PARENT = /(?:^|[\\/])\.\.(?:[\\/]|$)/;

/** Null too when a `..` after a link could mean either of two directories. */
const resolved = async (cwd: string): Promise<string | null> => {
  if (!isAbsolute(cwd)) return null;

  try {
    const real = await realpath(cwd);

    return PARENT.test(cwd) && (await realpath(normalize(cwd))) !== real ? null : real;
  } catch {
    return null;
  }
};

const same = (a: string, b: string) => isAbsolute(a) && isAbsolute(b) && relative(a, b) === "";

/**
 * Whether `cwd` is the directory `place` was sent to, by its name then or by what it resolved to. A
 * Harness may tidy the name (`./sub`), and a start with a `..` that is unclear has no `realCwd`.
 */
const names = (place: Place, cwd: string) =>
  place.cwd === cwd ||
  (!PARENT.test(cwd) &&
    (same(place.cwd, cwd) || (place.realCwd !== null && same(place.realCwd, cwd))));

export class CommandPlaces {
  private readonly places = new Map<string, Place>();
  /** Runs left in the background, by command: the call that collects one doesn't say which. */
  private readonly launches = new Map<string, ReadonlyArray<Place>>();

  /** `item` with `realCwd`: what its directory was as it started, null when that isn't known. */
  located(sessionId: SessionId, item: TurnItem): Effect.Effect<TurnItem> {
    if (!TurnItem.guards.CommandExecution(item) || item.origin === "user")
      return Effect.succeed(item);

    return Effect.map(
      Effect.promise(() => this.realCwd(sessionId, item)),
      (realCwd) => TurnItem.cases.CommandExecution.make({ ...item, realCwd })
    );
  }

  private async realCwd(sessionId: SessionId, item: Command) {
    const key = `${sessionId}\0${item.id}`;
    const known = this.places.get(key);

    const realCwd =
      item.status === "running"
        ? await this.starting(known, item)
        : this.ending(sessionId, known, item);

    const place = {
      cwd: item.cwd,
      realCwd,
      said: item.realCwd !== null,
      ended: item.status !== "running",
    };

    keep(this.places, key, place);

    if (place.ended && item.processFinished === false && known?.ended !== true) {
      const launched = `${sessionId}\0${item.command}`;
      keep(this.launches, launched, [...(this.launches.get(launched) ?? []), place]);
    }

    return realCwd;
  }

  private async starting(known: Place | undefined, item: Command) {
    if (item.realCwd === null) return null;

    if (known?.cwd === item.cwd && known.realCwd !== null) return known.realCwd;

    // A driver that resolved it before the command ran, which may come after the first update.
    if (item.realCwd !== undefined) return item.realCwd;

    // One that was said and couldn't be resolved then isn't resolved later; nor is one that ended.
    return known?.cwd === item.cwd && (known.said || known.ended) ? null : resolved(item.cwd);
  }

  /** Never resolved here: a link may have been re-pointed since the command started. */
  private ending(sessionId: SessionId, known: Place | undefined, item: Command) {
    if (item.realCwd === null) return null;

    if (known !== undefined && names(known, item.cwd) && known.realCwd !== null)
      return known.realCwd;

    return item.backgroundTaskId == null || known?.ended === true
      ? null
      : this.collected(`${sessionId}\0${item.command}`, item.cwd);
  }

  /** Where the background run a call collects was launched; null when its launches disagree. */
  private collected(launched: string, cwd: string) {
    const launches = this.launches.get(launched) ?? [];
    const candidates = launches.filter((launch) => names(launch, cwd));
    const [first] = candidates;

    if (first === undefined) return null;

    // Which of two that disagree has ended isn't known, so the ones left stay unclear.
    if (candidates.some(({ realCwd }) => realCwd !== first.realCwd)) return null;
    const left = launches.filter((launch) => launch !== first);

    if (left.length === 0) this.launches.delete(launched);
    else keep(this.launches, launched, left);

    return first.realCwd;
  }
}
