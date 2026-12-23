import { describe, expect, test } from "bun:test";
import { Command, type SessionId } from "@polaris/protocol";
import { type ForkFrom, forkTurn } from "./fork.ts";

const from = (turnId: string): ForkFrom => ({
  hostId: "mac",
  sessionId: "s1",
  turnId,
  harness: "codex",
});

/** A Host that keeps each command and answers when told; what the phone then did. */
const host = () => {
  const sent: Array<Command> = [];
  const answers: Array<(refusal: string | null) => void> = [];
  const opened: Array<SessionId> = [];
  const alerts: Array<string> = [];
  let inFront = true;

  return {
    sent,
    opened,
    alerts,
    leave: () => {
      inFront = false;
    },
    answer: (refusal: string | null) => answers.shift()?.(refusal),
    fork: (turnId: string) =>
      forkTurn(
        from(turnId),
        (command) => {
          sent.push(command);

          return new Promise((resolve) => answers.push(resolve));
        },
        {
          inFront: () => inFront,
          open: (id) => opened.push(id),
          onRefused: (reason) => alerts.push(reason),
        }
      ),
  };
};

const forked = (command: Command | undefined) =>
  command !== undefined && Command.guards.ForkSession(command) ? command : null;

describe("Fork from here", () => {
  test("forks the Turn on its session's Harness and Model, then opens the session it named", async () => {
    const mac = host();
    const done = mac.fork("opens");

    expect(mac.opened).toEqual([]);
    mac.answer(null);
    await done;

    const command = forked(mac.sent[0]);

    expect(command).toMatchObject({
      fromSessionId: "s1",
      fromTurnId: "opens",
      harness: "codex",
      model: null,
      effort: null,
    });
    expect(mac.opened.map(String)).toEqual([String(command?.sessionId)]);
    expect(mac.alerts).toEqual([]);
  });

  test("a second tap while the first is on its way forks once", async () => {
    const mac = host();
    const both = [mac.fork("twice"), mac.fork("twice")];

    mac.answer(null);
    await Promise.all(both);

    expect([mac.sent.length, mac.opened.length]).toEqual([1, 1]);
  });

  test("a fork that lands after its thread was left opens nothing", async () => {
    const mac = host();
    const done = mac.fork("left");

    mac.leave();
    mac.answer(null);
    await done;

    expect([mac.sent.length, mac.opened, mac.alerts]).toEqual([1, [], []]);
  });

  test("a refusal is said and opens nothing, and the Turn can be forked again", async () => {
    const mac = host();
    const first = mac.fork("again");

    mac.answer("the Turn is still in flight");
    await first;

    expect([mac.opened, mac.alerts]).toEqual([[], ["the Turn is still in flight"]]);

    const second = mac.fork("again");

    mac.answer(null);
    await second;
    expect(mac.opened.length).toBe(1);
  });
});
