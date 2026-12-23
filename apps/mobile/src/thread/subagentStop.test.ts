import { describe, expect, test } from "bun:test";
import { Command, decideDeviceAccess } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import {
  stopFailure,
  stopPending,
  stopSubagent,
  type StopTarget,
  StopView,
  stopViewOf,
} from "./subagentStop.ts";

const DOMAINS = {
  status: ["working", "completed", "failed", "interrupted"],
  polaris: [false, true],
  harnessStops: [false, true],
  teammate: [false, true],
  away: [false, true],
  pending: [false, true],
} as const;

describe("Stop on a Subagent, by its state, kind, viewer and Host", () => {
  test("offered to the owner on a working one that can be stopped, and nowhere else", () => {
    forEveryCombination(DOMAINS, (input) => {
      const offered =
        input.status === "working" && !input.teammate && (input.polaris || input.harnessStops);

      expect(StopView.$is("None")(stopViewOf(input))).toBe(!offered);
    });
  });

  test("it can be pressed only while the Host is there and no Stop is on its way", () => {
    forEveryCombination(DOMAINS, (input) => {
      const view = stopViewOf(input);

      if (!StopView.$is("None")(view))
        expect(StopView.$is("Ready")(view)).toBe(!input.away && !input.pending);
    });
  });
});

const harnessOwn = (subagentId: string): StopTarget => ({
  hostId: "mac",
  sessionId: "s1",
  subagentId,
  child: null,
});

describe("stopping", () => {
  test("a Harness's Subagent stops in its parent; a Polaris Subagent's own session is interrupted", async () => {
    const sent: Array<Command> = [];

    const dispatch = async (command: Command) => {
      sent.push(command);

      return null;
    };

    await stopSubagent(harnessOwn("sa-1"), dispatch, () => undefined);
    await stopSubagent({ ...harnessOwn("sa-2"), child: "child" }, dispatch, () => undefined);

    const [stopped, interrupted] = sent;

    if (stopped === undefined || !Command.guards.StopSubagent(stopped)) throw new Error("no Stop");

    if (interrupted === undefined || !Command.guards.Interrupt(interrupted))
      throw new Error("no Interrupt");
    expect([stopped.sessionId, stopped.subagentId, interrupted.sessionId].map(String)).toEqual([
      "s1",
      "sa-1",
      "child",
    ]);
    expect(sent.map((c) => decideDeviceAccess("dispatch", c._tag, c))).toEqual([null, null]);
  });

  test("a second tap waits for the first; a refusal is said once and Stop comes back", async () => {
    const answers: Array<(refusal: string | null) => void> = [];
    const said: Array<string> = [];
    const target = harnessOwn("sa-slow");
    const dispatch = () => new Promise<string | null>((resolve) => answers.push(resolve));

    const first = stopSubagent(target, dispatch, (reason) => said.push(reason));
    const second = stopSubagent(target, dispatch, (reason) => said.push(reason));

    expect([answers.length, stopPending(target), stopPending(harnessOwn("sa-other"))]).toEqual([
      1,
      true,
      false,
    ]);

    answers[0]?.("no such subagent");
    await Promise.all([first, second]);

    expect([said, stopPending(target)]).toEqual([["no such subagent"], false]);
    expect(stopFailure(target)).toBe("Couldn't stop the subagent");
  });
});
