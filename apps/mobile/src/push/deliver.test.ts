import { describe, expect, test } from "bun:test";
import {
  ApprovalDecision,
  Command,
  CommandId,
  LinkedDeviceId,
  RequestId,
  SessionId,
} from "@polaris/protocol";
import type { Answer } from "./answer.ts";
import {
  type AnswerHost,
  deliverAnswer,
  sendAnswer,
  unlinkNotice,
  unsentNotice,
} from "./deliver.ts";

const answer: Answer = {
  hostId: "h1",
  dispatch: {
    commandId: CommandId.make("push-answer:h1:r1"),
    command: Command.cases.RespondToApproval.make({
      sessionId: SessionId.make("s1"),
      requestId: RequestId.make("r1"),
      decision: ApprovalDecision.cases.Allow.make({ remember: false }),
    }),
  },
};

/** Everything already due has run: an answer that didn't wait for the Hosts has read them. */
const pendingWork = () => new Promise<void>((resolve) => void setImmediate(resolve));

/** A Host that comes live once it is asked to retry (`never` doesn't) and records what it's sent. */
const fakeHost = (comes: "live" | "never") => {
  let live = false;
  const listeners = new Set<() => void>();
  const sent: Array<Answer["dispatch"]> = [];
  const unlinked: Array<string> = [];
  const retries: Array<number> = [];

  const host: AnswerHost = {
    hostId: "h1",
    isLive: () => live,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    unlink: async (id) => {
      if (!live) throw new Error("offline");
      unlinked.push(id);
    },
    dispatch: async (payload) => {
      if (!live) throw new Error("offline");
      sent.push(payload);
    },
    retryNow: () => {
      retries.push(Date.now());

      if (comes === "never") return;
      // After the caller subscribed, as a connection's hello would be.
      queueMicrotask(() => {
        live = true;

        for (const listener of listeners) listener();
      });
    },
  };

  return { host, sent, unlinked, retries, listeners };
};

describe("sending an answer after a wake", () => {
  test("waits for the Host to come live, then dispatches the answer once", async () => {
    const fake = fakeHost("live");

    expect(await sendAnswer([fake.host], answer)).toBe("sent");
    expect(fake.sent).toEqual([answer.dispatch]);
    expect(fake.retries).toHaveLength(1);
    expect(fake.listeners.size).toBe(0);
  });

  test("a Host that doesn't come back in time is offline, and nothing is sent", async () => {
    const fake = fakeHost("never");

    expect(await sendAnswer([fake.host], answer, 50)).toBe("offline");
    expect(fake.sent).toEqual([]);
    expect(fake.listeners.size).toBe(0);
  });

  test("an answer for a Host this app doesn't know goes nowhere", async () => {
    expect(await sendAnswer([], answer, 50)).toBe("no-host");
  });
});

// RV2 / RX1-5: an action that launches the app arrives before the Keychain is read.
describe("answering from a cold start", () => {
  test("waits for the linked Hosts to load instead of finding none", async () => {
    const fake = fakeHost("live");
    let hosts: ReadonlyArray<AnswerHost> = [];
    const loaded = Promise.withResolvers<void>();

    const outcome = deliverAnswer(loaded.promise, () => hosts, answer);
    await pendingWork();
    hosts = [fake.host];
    loaded.resolve();

    expect(await outcome).toBe("sent");
    expect(fake.sent).toEqual([answer.dispatch]);
  });

  test("an answer that couldn't be sent says so, naming the host", () => {
    expect(unsentNotice("sent", "Vega Studio")).toBeNull();
    expect(unsentNotice("offline", "Vega Studio")).toEqual({
      title: "Your answer wasn't sent",
      body: "Vega Studio didn't answer. Open Polaris to answer again.",
    });
  });
});

describe("unlinking the announced browser", () => {
  const target = { hostId: "h1", deviceId: LinkedDeviceId.make("safari") };
  test("a cold start waits for the right Host, then unlinks there without dispatching", async () => {
    const first = fakeHost("live");
    const second = fakeHost("live");
    const loaded = Promise.withResolvers<void>();
    let hosts: ReadonlyArray<AnswerHost> = [];
    const answer = deliverAnswer(loaded.promise, () => hosts, target);
    await pendingWork();
    hosts = [{ ...first.host, hostId: "h2" }, second.host];
    loaded.resolve();
    expect(await answer).toBe("sent");
    expect(second.unlinked).toEqual(["safari"]);
    expect(first.unlinked).toEqual([]);
    expect(second.sent).toEqual([]);
    expect(unlinkNotice("sent", "Vega Studio")).toBeNull();
  });
  test("refusal, a removed Host, and a timeout never report success", async () => {
    const { host, unlinked } = fakeHost("never");
    expect(await sendAnswer([], target)).toBe("no-host");
    expect(await sendAnswer([host], target, 10)).toBe("offline");
    expect(await sendAnswer([{ ...host, isLive: () => true }], target)).toBe("failed");
    expect(unlinked).toEqual([]);
    expect(unlinkNotice("failed", "Vega Studio")?.body).toContain("Devices to check Vega Studio");
  });
});
