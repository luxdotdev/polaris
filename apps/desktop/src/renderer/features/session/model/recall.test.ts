import { describe, expect, test } from "bun:test";
import { Actor, CommandId, PersonId, QueuedTurn, ShareId, TurnId } from "@polaris/protocol";
import { at, sessionId } from "../../../store/fixtures.testing.ts";
import { nextQueued, type Outgoing, queuedOutgoing, steerOutgoing } from "./outbox.ts";
import type { QueueViewer } from "./queue.ts";
import { clearRecalled, recallables, sendRecalled, stillWaiting } from "./recall.ts";

const maya = Actor.cases.Teammate.make({
  shareId: ShareId.make("share-maya"),
  personId: PersonId.make("person-maya"),
  name: "Maya Chen",
});

const owner = Actor.cases.Client.make({});

const queued = (id: string, actor: Actor) =>
  new QueuedTurn({
    id: TurnId.make(id),
    sessionId,
    prompt: `prompt ${id}`,
    attachments: [],
    actor,
    queuedAt: at,
    editedAt: null,
    approves: true,
  });

const OWNER: QueueViewer = { kind: "owner" };

const texts = (
  outbox: ReadonlyArray<Outgoing>,
  viewer: QueueViewer = OWNER,
  turns: Array<QueuedTurn> = [],
  steers = false
) => recallables({ outbox, queued: turns, viewer, steers }).map((r) => `${r.kind}:${r.text}`);

describe("what ↑ in an empty composer takes back (ENG-1134)", () => {
  test("waiting follow-ups, newest first; not ones sending, failed, steers or shell commands", () => {
    const sending: Outgoing = { ...queuedOutgoing("in flight", []), status: "sending" };
    const failed: Outgoing = { ...queuedOutgoing("refused", []), status: "failed" };

    const outbox = [
      queuedOutgoing("first", []),
      sending,
      failed,
      steerOutgoing([], "t0", "a steer"),
      queuedOutgoing("ls", [], true),
      queuedOutgoing("second", []),
    ];

    expect(texts(outbox)).toEqual(["outbox:second", "outbox:first"]);
  });

  test("in a shared queue, only the viewer's own Turns, newest first", () => {
    const turns = [queued("q1", owner), queued("q2", maya), queued("q3", owner)];
    const asMaya: QueueViewer = { kind: "teammate", names: ["Maya Chen"] };

    expect(texts([], OWNER, turns)).toEqual(["queued-turn:prompt q3", "queued-turn:prompt q1"]);
    expect(texts([], asMaya, turns)).toEqual(["queued-turn:prompt q2"]);
  });

  test("nothing waiting, nothing to take: ↑ is history's", () => {
    expect(texts([{ ...queuedOutgoing("x", []), status: "sent" }])).toEqual([]);
  });
});

describe("the held message", () => {
  const held = { kind: "outbox", id: "out-1", text: "run the tests" } as const;

  test("sending a changed draft edits it; unchanged it just lets go", () => {
    expect(sendRecalled(held, "run the fast tests")).toEqual({
      kind: "edit",
      target: held,
      text: "run the fast tests",
    });
    expect(sendRecalled(held, "run the tests")).toEqual({ kind: "release", target: held });
  });

  test("clearing the draft cancels it; any other edit keeps it held", () => {
    expect(clearRecalled(held, "  ")).toEqual({ kind: "cancel", target: held });
    expect(sendRecalled(held, "")).toEqual({ kind: "cancel", target: held });
    expect(clearRecalled(held, "run")).toBeNull();
  });

  test("it lets go once it left the queue (started, or cancelled elsewhere)", () => {
    const turn = { kind: "queued-turn", id: TurnId.make("q1"), text: "x" } as const;

    const list = recallables({
      outbox: [],
      queued: [queued("q1", owner)],
      viewer: OWNER,
      steers: false,
    });

    expect(stillWaiting(turn, list)).toMatchObject({ id: "q1", text: "prompt q1" });
    expect(stillWaiting(turn, [])).toBeNull();
  });

  test("a held follow-up isn't sent when the session takes a Turn", () => {
    const first = queuedOutgoing("first", []);
    const second = queuedOutgoing("second", []);

    expect(nextQueued([first, second], first.id)).toBe(second);
    expect(nextQueued([second], second.id)).toBeNull();
  });
});

describe("↑ takes back a steer too, where the Host can (ENG-1136)", () => {
  const sentSteer = (text: string): Outgoing => ({
    ...steerOutgoing([], "t0", text),
    status: "sent",
    commandId: CommandId.make(`cmd-${text}`),
  });

  test("a steer the Daemon took comes back in the outbox's order, with the commandId it sent", () => {
    const outbox = [queuedOutgoing("follow-up", []), sentSteer("use tabs")];

    expect(texts(outbox, OWNER, [], true)).toEqual(["steer:use tabs", "outbox:follow-up"]);
    expect(recallables({ outbox, queued: [], viewer: OWNER, steers: true })[0]).toMatchObject({
      kind: "steer",
      commandId: "cmd-use tabs",
      answer: "asking",
    });
  });

  test("not on a Host without RecallSteer, nor a steer still sending or failed", () => {
    const sending: Outgoing = { ...sentSteer("sending"), status: "sending" };
    const failed: Outgoing = { ...sentSteer("failed"), status: "failed" };

    expect(texts([sentSteer("use tabs")])).toEqual([]);
    expect(texts([sending, failed], OWNER, [], true)).toEqual([]);
  });
});
