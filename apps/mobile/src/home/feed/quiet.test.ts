import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { RECONNECT_GRACE_MS } from "../../runtime/useAfter.ts";
import {
  OPENING_WAIT_MS,
  RESUME_BRIEF_MS,
  RESUME_WINDOW_MS,
  ShownConnection,
  shownConnectionOf,
  trackQuiet,
} from "./quiet.ts";

const { Connected, Settling, Updating, Away } = ShownConnection;

describe("what is said of a Connection State", () => {
  const DOMAINS = {
    state: ["connected", "reconnecting", "needs-attention", "offline"],
    phase: ["launch", "resume", "dropped"],
    failed: [false, true],
    waited: ["none", "brief", "long"],
  } as const;

  test("a connected Host is connected, and one that waits on the user or too long is named", () => {
    forEveryCombination(DOMAINS, (c) => {
      const shown = shownConnectionOf(c);

      expect(ShownConnection.$is("Connected")(shown)).toBe(c.state === "connected");

      if (c.state === "connected") return;

      if (c.state === "needs-attention" || c.waited === "long")
        expect(shown).toEqual(Away({ connection: c.state }));
    });
  });

  test("a first attempt is quiet until it fails, and never says another state than the true one", () => {
    forEveryCombination(DOMAINS, (c) => {
      const shown = shownConnectionOf(c);

      const first =
        c.phase !== "dropped" && c.state !== "connected" && c.state !== "needs-attention";

      if (first && c.waited !== "long") expect(ShownConnection.$is("Away")(shown)).toBe(c.failed);

      if (ShownConnection.$is("Updating")(shown)) expect(first).toBe(true);

      if (ShownConnection.$is("Away")(shown)) expect<string>(shown.connection).toBe(c.state);
    });
  });
});

describe("a connection followed", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const follow = (state: ConnectionState) => {
    let status = { state, attempt: 0 };
    let changed = () => {};

    let resumed = () => {};

    let at: number | null = null;

    const track = trackQuiet(
      {
        status: () => status,
        subscribe: (listener) => {
          changed = listener;

          return () => {};
        },
      },
      {
        at: () => at,
        subscribe: (listener) => {
          resumed = listener;

          return () => {};
        },
      }
    );

    const heard: ShownConnection[] = [];

    track.subscribe(() => heard.push(track.get()));

    return {
      get: track.get,
      heard,
      say: (next: ConnectionState, attempt = 0) => {
        status = { state: next, attempt };
        changed();
      },
      resume: () => {
        at = Date.now();
        resumed();
      },
    };
  };

  test("a launch that connects in time never names the Host", () => {
    const host = follow("reconnecting");

    expect(host.get()).toEqual(Updating());
    jest.advanceTimersByTime(OPENING_WAIT_MS - 1);
    host.say("connected");
    jest.advanceTimersByTime(OPENING_WAIT_MS);
    expect(host.heard).toEqual([Connected()]);
  });

  test("a launch names the Host at its first failed attempt, or once the wait runs out", () => {
    const failing = follow("reconnecting");
    const silent = follow("reconnecting");

    failing.say("reconnecting", 1);
    expect(failing.get()).toEqual(Away({ connection: "reconnecting" }));
    jest.advanceTimersByTime(OPENING_WAIT_MS);
    expect(silent.heard).toEqual([Away({ connection: "reconnecting" })]);
  });

  // ENG-498: a reconnect shorter than the grace period doesn't dim Home.
  test("a brief drop says nothing; a longer one is named, and so is Offline at once", () => {
    const host = follow("connected");

    host.say("reconnecting");
    jest.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
    host.say("connected");
    host.say("reconnecting");
    host.say("connected");
    expect(host.get()).toEqual(Connected());

    host.say("reconnecting");
    jest.advanceTimersByTime(RECONNECT_GRACE_MS);
    expect(host.get()).toEqual(Away({ connection: "reconnecting" }));

    const gone = follow("connected");

    gone.say("offline");
    expect(gone.get()).toEqual(Away({ connection: "offline" }));
  });

  test("coming back makes an away Host's next attempt a first one: silent, updating, then named", () => {
    const host = follow("connected");

    host.say("offline", 7);
    expect(host.get()).toEqual(Away({ connection: "offline" }));
    host.resume();
    expect(host.get()).toEqual(Settling());
    jest.advanceTimersByTime(RESUME_BRIEF_MS);
    expect(host.get()).toEqual(Updating());
    host.say("reconnecting", 8);
    expect(host.get()).toEqual(Away({ connection: "reconnecting" }));
  });

  test("a link found dead just after coming back is the resume's; a later drop is its own", () => {
    const soon = follow("connected");

    soon.resume();
    jest.advanceTimersByTime(RESUME_WINDOW_MS - 1);
    soon.say("reconnecting");
    jest.advanceTimersByTime(RECONNECT_GRACE_MS);
    expect(soon.get()).toEqual(Updating());

    const later = follow("connected");

    later.resume();
    jest.advanceTimersByTime(RESUME_WINDOW_MS);
    later.say("reconnecting");
    jest.advanceTimersByTime(RECONNECT_GRACE_MS);
    expect(later.get()).toEqual(Away({ connection: "reconnecting" }));
  });
});
