/**
 * The access check at the send boundary (ENG-1084): every command the Desktop App sends that
 * carries a Model (a new session, a Model switch, a Fork) and every feed that runs one (an inline
 * proposal, a commit message) passes here first. A Model the account can't run is never sent.
 */
import {
  type Command,
  type HarnessKind,
  type ModelGate,
  normalizeDaybreak,
} from "@polaris/protocol";
import { Match, Result } from "effect";
import type { StoreApi } from "zustand/vanilla";
import type { AppState } from "../../store/store.ts";
import { currentListing } from "./listings.ts";
import { gateOfId, refusal } from "./model/security.ts";

let app: StoreApi<AppState> | null = null;

/** Lets the check read the sessions a Model switch or a Fork names. */
export const connectModelGate = (store: StoreApi<AppState> | null) => {
  app = store;
};

const sessionOf = (hostKey: string, sessionId: string) =>
  app?.getState().hostModels[hostKey]?.sessions.get(sessionId)?.session;

/** The Host announced `session.daybreak`, so it honours a `daybreak` it is sent (ADR 0147). */
const takesDaybreak = (hostKey: string) =>
  app
    ?.getState()
    .hosts.find((h) => h.key === hostKey)
    ?.status.capabilities.includes("session.daybreak") ?? false;

/** An older Daemon would drop the option and run the Turn without it. */
export const DAYBREAK_NEEDS_UPDATE =
  "This host's daemon doesn't take Daybreak yet. Update Polaris there, or turn Daybreak off.";

/** The Harness that lists a gated Model, for a switch on a session this window doesn't know. */
const HARNESS_OF_GATE: Readonly<Record<ModelGate, HarnessKind>> = {
  daybreak: "codex",
  mythos: "claude",
};

interface Sent {
  readonly harness: HarnessKind | undefined;
  readonly model: string | null;
  /** The session runs with Daybreak after the command (ADR 0147). */
  readonly daybreak: boolean;
  /** The command itself says `daybreak: true`. */
  readonly asks: boolean;
}

/** The Model a command makes a session run, a Fork's inherited one included. */
const sentModel = (hostKey: string, command: Command): Sent | null =>
  Match.value(command).pipe(
    Match.tag("StartSession", (c): Sent => ({
      harness: c.harness,
      model: c.model,
      daybreak: c.daybreak === true,
      asks: c.daybreak === true,
    })),
    Match.tag("SetModel", (c): Sent => {
      const session = sessionOf(hostKey, c.sessionId);

      // An absent Daybreak keeps the session's.
      return {
        harness: session?.harness,
        model: c.model,
        daybreak: c.daybreak ?? session?.daybreak === true,
        asks: c.daybreak === true,
      };
    }),
    Match.tag("ForkSession", (c): Sent => {
      const parent = sessionOf(hostKey, c.fromSessionId);
      // A null Model keeps the parent's when the Harness stays the same, and so does Daybreak.
      const same = parent?.harness === c.harness;
      const model = c.model ?? (same ? parent.model : null);
      const inherits = same && model === parent.model && parent.daybreak === true;

      return {
        harness: c.harness,
        model,
        daybreak: c.daybreak ?? inherits,
        asks: c.daybreak === true,
      };
    }),
    Match.orElse(() => null)
  );

/**
 * Why the account can't run `model` (with Daybreak when `daybreak`) on this Host's `harness`
 * (its gate's Harness when unknown), from the newest listing. Null, at once, for a Model no
 * gate holds and no Daybreak, so its send never waits.
 */
export const accessRefusal = (
  hostKey: string,
  harness: HarnessKind | undefined,
  model: string | null,
  daybreak = false
): Promise<string | null> | null => {
  const pick = normalizeDaybreak({ model, daybreak });

  // A retired Red id is refused whatever the account has; a Blue one is Daybreak on gpt-6-sol.
  if (Result.isFailure(pick)) return Promise.resolve(pick.failure.message);
  const gate = pick.success.daybreak ? "daybreak" : gateOfId(model);

  if (gate === null) return null;

  return currentListing(hostKey, harness ?? HARNESS_OF_GATE[gate]).then((listing) =>
    refusal(listing, model, daybreak)
  );
};

/** Why `command` can't be sent: the account can't run the Model it carries. */
export const modelRefusal = (hostKey: string, command: Command): Promise<string | null> | null => {
  const sent = sentModel(hostKey, command);

  if (sent === null) return null;

  if (sent.asks && !takesDaybreak(hostKey)) return Promise.resolve(DAYBREAK_NEEDS_UPDATE);

  return accessRefusal(hostKey, sent.harness, sent.model, sent.daybreak);
};

/**
 * Opens a feed that runs `model` (`inline.propose`, `commit.suggestMessage`) only once the
 * account may run it; else `refused` gets the Daemon's words. The returned stop works throughout.
 */
export const whenGranted = (
  hostKey: string,
  harness: HarnessKind,
  model: string | null,
  open: () => () => void,
  refused: (message: string) => void
): (() => void) => {
  const checking = accessRefusal(hostKey, harness, model);

  if (checking === null) return open();
  let stopped = false;
  let close: (() => void) | null = null;

  void checking.then((denied) => {
    if (stopped) return;

    if (denied === null) close = open();
    else refused(denied);
  });

  return () => {
    stopped = true;
    close?.();
  };
};
