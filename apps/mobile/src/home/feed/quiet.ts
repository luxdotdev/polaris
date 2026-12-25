/**
 * What the screens say of a Host's Connection State (ENG-498, ENG-1821): the first attempt after a
 * launch or a resume reads as updating, and a brief drop as still connected, until an attempt
 * really fails or a sensible wait passes. One track per connection, so every screen says the same.
 */
import type { ConnectionState } from "@polaris/protocol";
import type { AwayState } from "@polaris/view-state";
import { Data } from "effect";
import { RECONNECT_GRACE_MS } from "../../runtime/useAfter.ts";

export type ShownConnection = Data.TaggedEnum<{
  Connected: Record<never, never>;
  /** A brief drop: nothing on screen changes. */
  Settling: Record<never, never>;
  /** The first attempt since the app opened or came back. */
  Updating: Record<never, never>;
  Away: { readonly connection: AwayState };
}>;

export const ShownConnection = Data.taggedEnum<ShownConnection>();

/** How this absence began: with the launch, with the app coming back, or while it was in front. */
export type Phase = "launch" | "resume" | "dropped";

/** How far the wait has run: `brief` ends a resume's silence, `long` ends every quiet one. */
export type Waited = "none" | "brief" | "long";

export interface ShownInput {
  readonly state: ConnectionState;
  readonly phase: Phase;
  /** An attempt failed since the absence began. */
  readonly failed: boolean;
  readonly waited: Waited;
}

export const shownConnectionOf = ({
  state,
  phase,
  failed,
  waited,
}: ShownInput): ShownConnection => {
  if (state === "connected") return ShownConnection.Connected();

  const away = ShownConnection.Away({ connection: state });

  // It waits on the user, so no attempt under way can change what it says.
  if (state === "needs-attention" || waited === "long") return away;

  if (phase === "dropped") return state === "reconnecting" ? ShownConnection.Settling() : away;

  if (failed) return away;

  return phase === "resume" && waited === "none"
    ? ShownConnection.Settling()
    : ShownConnection.Updating();
};

/** A resume answered within this says nothing at all. */
export const RESUME_BRIEF_MS = 1_000;

/** How long a first attempt may take before the Host is named as it is. */
export const OPENING_WAIT_MS = 10_000;

/** A dead link is found by a ping after the app comes back: a drop this soon is the resume's. */
export const RESUME_WINDOW_MS = 8_000;

/** The absence as tracked; null while connected. */
export interface Absence {
  readonly phase: Phase;
  readonly since: number;
  /** The failed attempts already counted when it began. */
  readonly before: number;
}

interface Seen {
  readonly state: ConnectionState;
  readonly attempt: number;
}

/** The absence after the connection says `seen`; `resumedAt` is when the app last came back. */
export const onStatus = (
  absence: Absence | null,
  seen: Seen,
  resumedAt: number | null,
  now: number
): Absence | null => {
  if (seen.state === "connected") return null;

  if (absence === null) {
    const resumed = resumedAt !== null && now - resumedAt < RESUME_WINDOW_MS;

    return { phase: resumed ? "resume" : "dropped", since: now, before: seen.attempt };
  }

  // A retry may start the count again: a failure after it still counts.
  return seen.attempt < absence.before ? { ...absence, before: seen.attempt } : absence;
};

export const onResume = (absence: Absence | null, seen: Seen, now: number): Absence | null =>
  absence === null || seen.state === "connected"
    ? null
    : { phase: "resume", since: now, before: seen.attempt };

const boundaries = (phase: Phase) => ({
  brief: phase === "resume" ? RESUME_BRIEF_MS : 0,
  long: phase === "dropped" ? RECONNECT_GRACE_MS : OPENING_WAIT_MS,
});

export const waitedOf = ({ phase, since }: Absence, now: number): Waited => {
  const { brief, long } = boundaries(phase);
  const elapsed = now - since;

  if (elapsed >= long) return "long";

  return elapsed >= brief ? "brief" : "none";
};

/** When what is shown may next change by itself; null once the wait is over. */
const nextAt = (absence: Absence, now: number): number | null => {
  const { brief, long } = boundaries(absence.phase);

  return [absence.since + brief, absence.since + long].find((boundary) => boundary > now) ?? null;
};

/** The part of a HostConnection a track reads; a thread's test host has no `attempt`. */
export interface QuietSource {
  readonly status: () => { readonly state: ConnectionState; readonly attempt?: number };
  readonly subscribe: (listener: () => void) => () => void;
}

export interface QuietTrack {
  /** The same value until what is shown changes. */
  readonly get: () => ShownConnection;
  readonly subscribe: (listener: () => void) => () => void;
}

const same = (a: ShownConnection, b: ShownConnection) =>
  ShownConnection.$is("Away")(a) && ShownConnection.$is("Away")(b)
    ? a.connection === b.connection
    : a._tag === b._tag;

export interface Resumes {
  /** When the app last came back to the front; null before it ever did. */
  readonly at: () => number | null;
  readonly subscribe: (listener: () => void) => () => void;
}

/** Follows `source` for as long as it lives: a closed connection drops its listeners. */
export const trackQuiet = (source: QuietSource, resumes: Resumes): QuietTrack => {
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const seen = (): Seen => {
    const { state, attempt = 0 } = source.status();

    return { state, attempt };
  };

  const first = seen();

  // A connection just opened hasn't dropped: its first attempt is on its way.
  let absence: Absence | null =
    first.state === "reconnecting"
      ? { phase: "launch", since: Date.now(), before: 0 }
      : onStatus(null, first, resumes.at(), Date.now());

  const look = (): ShownConnection => {
    const { state, attempt } = seen();

    if (absence === null) return ShownConnection.Connected();

    return shownConnectionOf({
      state,
      phase: absence.phase,
      failed: attempt > absence.before,
      waited: waitedOf(absence, Date.now()),
    });
  };

  let shown = look();

  const update = () => {
    if (timer !== null) clearTimeout(timer);
    const at = absence === null ? null : nextAt(absence, Date.now());

    timer = at === null ? null : setTimeout(update, at - Date.now());
    const next = look();

    if (same(shown, next)) return;
    shown = next;

    for (const listener of listeners) listener();
  };

  source.subscribe(() => {
    absence = onStatus(absence, seen(), resumes.at(), Date.now());
    update();
  });
  resumes.subscribe(() => {
    absence = onResume(absence, seen(), Date.now());
    update();
  });
  update();

  return {
    get: () => shown,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
  };
};
