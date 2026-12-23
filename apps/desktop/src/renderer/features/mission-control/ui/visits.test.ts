import "../../../test/dom.testing.ts";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { type Command, SessionId, WorkspaceId } from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { Commands } from "../../../commands.ts";
import type { HostModel } from "../../../store/hostModel.ts";
import { INTENTIONAL_VISIT_MS } from "../model/frecency.ts";
import {
  createVisitTracker,
  noteRecent,
  useVisits,
  type ViewedSession,
  viewedSession,
} from "./visits.ts";

afterEach(cleanup);

const withUnseen = (model: HostModel, id: string, since: string): HostModel => {
  const entry = model.sessions.get(id);

  if (entry === undefined) throw new Error(`no session ${id}`);

  return {
    ...model,
    sessions: new Map([...model.sessions, [id, { ...entry, unseenSince: since }]]),
  };
};

const announcing = (key: string): HostView => {
  const view = hostView(key);

  return { ...view, status: { ...view.status, capabilities: ["session.unseen"] } };
};

const model = withUnseen(
  hostModel([
    {
      id: "billing",
      sessions: [
        { id: "unseen", state: "idle" },
        { id: "seen", state: "idle" },
      ],
    },
  ]),
  "unseen",
  "2026-12-08T00:00:00.000Z"
);

const state = {
  hosts: [announcing("current"), hostView("older")],
  sharedHosts: [],
  hostModels: { current: model, older: model },
};

interface ManualTimer {
  pending: { readonly run: () => void; readonly at: number } | null;
}

/** Drives a tracker on a manual clock and returns what it sent. */
const visit = (stays: ReadonlyArray<readonly [ViewedSession | null, number]>) => {
  const sent: Array<readonly [string, Command]> = [];
  let now = 0;

  const timer: ManualTimer = { pending: null };

  const tracker = createVisitTracker({
    state: () => state,
    send: (hostKey, command) => sent.push([hostKey, command]),
    note: () => undefined,
    schedule: (run, delayMs) => {
      const entry = { run, at: now + delayMs };

      timer.pending = entry;

      return () => {
        if (timer.pending === entry) timer.pending = null;
      };
    },
    now: () => now,
  });

  for (const [viewed, stayMs] of stays) {
    tracker.view(viewed, now);
    const end = now + stayMs;

    while (timer.pending !== null && timer.pending.at <= end) {
      const { run, at } = timer.pending;

      timer.pending = null;
      now = at;
      run();
    }

    now = end;
  }

  return sent;
};

const on = (hostKey: string, id: string): ViewedSession => ({
  hostKey,
  sessionId: SessionId.make(id),
});

describe("a visit marks an Unseen session seen", () => {
  test("a stay on an Unseen session sends exactly one MarkSessionSeen to its Host", () => {
    const sent = visit([[on("current", "unseen"), INTENTIONAL_VISIT_MS * 4]]);

    expect(sent).toEqual([
      ["current", Commands.MarkSessionSeen({ sessionId: SessionId.make("unseen") })],
    ]);
  });

  test("a glance shorter than a visit sends nothing", () => {
    expect(
      visit([
        [on("current", "unseen"), INTENTIONAL_VISIT_MS - 1],
        [null, INTENTIONAL_VISIT_MS],
      ])
    ).toEqual([]);
  });

  test.each([
    ["a seen session", on("current", "seen")],
    ["a Host without session.unseen", on("older", "unseen")],
    ["a Host not in the store", on("gone", "unseen")],
  ])("a visit to %s sends nothing", (_, viewed) => {
    expect(visit([[viewed, INTENTIONAL_VISIT_MS * 2]])).toEqual([]);
  });
});

describe("only the session on screen is in view", () => {
  const onScreen = {
    hostKey: "current",
    workspaceId: WorkspaceId.make("repo"),
    sessionId: SessionId.make("unseen"),
    pane: "session",
    settings: null,
    mode: "orchestrate",
    shared: null,
  } as const;

  test("the selected session in Orchestrate's session pane is in view", () => {
    expect(viewedSession(onScreen)).toEqual(on("current", "unseen"));
  });

  test.each([
    ["Edit", { mode: "edit" }],
    ["Review", { mode: "review" }],
    ["Settings", { settings: { section: "appearance", adding: false } }],
    ["New session", { pane: "new-session" }],
  ] as const)("a session still selected behind %s is not in view", (_, route) => {
    expect(viewedSession({ ...onScreen, ...route })).toBeNull();
  });

  test("a session shared with you is in view in its place", () => {
    const shared = on("friend", "theirs");

    expect(viewedSession({ ...onScreen, sessionId: null, shared })).toEqual(shared);
  });
});

describe("visits survive unusable storage", () => {
  test("a visit is noted when localStorage throws on read and write", () => {
    const refusing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };

    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    Object.defineProperty(globalThis, "localStorage", { value: refusing, configurable: true });

    try {
      noteRecent("session:current:unseen", 1, true);
    } finally {
      if (original === undefined) Reflect.deleteProperty(globalThis, "localStorage");
      else Object.defineProperty(globalThis, "localStorage", original);
    }

    const { log, recent } = renderHook(() => useVisits()).result.current;

    expect(recent[0]).toBe("session:current:unseen");
    expect(log["session:current:unseen"]).toContain(1);
  });
});
