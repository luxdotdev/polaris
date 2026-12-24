import { describe, expect, test } from "bun:test";
import { Command, SessionId } from "@polaris/protocol";
import type { Route } from "../../navigation/route.ts";
import { AT, session, snapshot, summary } from "../fixtures.testing.ts";
import type { HomeHost } from "../model/home.ts";
import { applyHostItem, emptyHostFeed } from "./fold.ts";
import { INTENTIONAL_VISIT_MS, stay, unseenInView } from "./visits.ts";

const host = (connection: HomeHost["connection"]): HomeHost => ({
  hostId: "h1",
  name: "studio",
  connection,
  followed: {
    state: applyHostItem(
      emptyHostFeed,
      snapshot({
        sessions: [
          summary(session({ id: "finished" }), [], AT),
          summary(session({ id: "read" }), [], null),
        ],
      })
    ),
    seen: true,
    error: null,
  },
});

const thread = (sessionId: string, hostId = "h1"): Route => ({
  screen: "thread",
  hostId,
  sessionId,
});

describe("only an Unseen session the user is looking at is in view", () => {
  test("its thread in front of an active app", () => {
    expect(unseenInView([host("connected")], thread("finished"), true)).toEqual({
      hostId: "h1",
      sessionId: "finished",
      since: AT,
    });
  });

  test.each<[string, HomeHost["connection"], Route, boolean]>([
    ["the app in the background", "connected", thread("finished"), false],
    ["a Host that is reconnecting", "reconnecting", thread("finished"), true],
    ["a session already seen", "connected", thread("read"), true],
    ["a Host this phone doesn't follow", "connected", thread("finished", "h2"), true],
    ["the tabs in front", "connected", { screen: "tabs" }, true],
    [
      "its Review in front",
      "connected",
      { screen: "review", hostId: "h1", sessionId: "finished", turnId: null },
      true,
    ],
  ])("not %s", (_, connection, front, active) => {
    expect(unseenInView([host(connection)], front, active)).toBeNull();
  });
});

/** Runs one stay on a manual clock, left after `ms`, and returns what it sent. */
const visit = (ms: number) => {
  const sent: Array<Command> = [];
  let due: { readonly run: () => void; readonly at: number } | null = null;

  const leave = stay(
    { sessionId: "finished", since: AT },
    (command) => sent.push(command),
    (run, at) => {
      due = { run, at };

      return () => {
        due = null;
      };
    }
  );

  const fire = () => {
    if (due !== null && due.at <= ms) due.run();
  };

  fire();
  leave();

  return { sent, pending: due !== null };
};

test("a session that stayed in view 5 seconds is marked seen on its Host", () => {
  expect(INTENTIONAL_VISIT_MS).toBe(5000);
  expect(visit(5000).sent).toEqual([
    Command.cases.MarkSessionSeen.make({ sessionId: SessionId.make("finished") }),
  ]);
});

test("a glance sends nothing, then or later", () => {
  expect(visit(4999)).toEqual({ sent: [], pending: false });
});
