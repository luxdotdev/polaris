import { describe, expect, test } from "bun:test";
import {
  ApprovalDecision,
  ApprovalRequest,
  Command,
  CommandId,
  LinkedDeviceId,
  RequestId,
  SessionId,
} from "@polaris/protocol";
import type { DaemonClient } from "@polaris/client/rpc";
import { needsYouBody } from "@polaris/protocol/relay";
import { Effect, Schema, Stream } from "effect";
import {
  AT,
  commandApproval,
  originApproval,
  question,
  secretRequest,
} from "../home/fixtures.testing.ts";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { snapshot } from "../thread/daemon.testing.ts";
import { type Answer, type AskedAnswer, routeOf, DEFAULT_ACTION } from "./answer.ts";
import {
  answerHost,
  type AnswerHost,
  deliverAnswer,
  requestData,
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
    request: () => Promise.resolve(null),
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

describe("allowing a request from its notification", () => {
  const asked = (reply: AskedAnswer["reply"], shown: string): AskedAnswer => ({
    hostId: "h1",
    sessionId: SessionId.make("s1"),
    requestId: RequestId.make("r1"),
    reply,
    shown,
  });

  /** A live Host whose session has `open` waiting, and what it was sent; null never answers. */
  const daemon = (open: ReadonlyArray<ApprovalRequest> | null) => {
    const decisions: Array<ApprovalDecision> = [];
    const first = snapshot([]);

    const subscribeSession = () =>
      open === null ? Stream.never : Stream.make({ ...first, pendingApprovals: open });

    const dispatch = ({ command }: { command: Command }) =>
      Effect.sync(() => {
        if (Command.guards.RespondToApproval(command)) decisions.push(command.decision);
      });

    const calls = {
      // SAFETY: answering takes the first item of the stream; that is all this returns.
      subscribeSession: subscribeSession as DaemonClient["subscribeSession"],
      // SAFETY: answering discards what dispatch succeeds with.
      dispatch: dispatch as DaemonClient["dispatch"],
    };

    // SAFETY: answering makes only these two calls.
    const client = calls as DaemonClient;

    // SAFETY: already live, so answerHost needs no subscription.
    const host = {
      hostId: "h1",
      live: () => ({}),
      run: <A, E>(operation: (c: DaemonClient) => Effect.Effect<A, E>) =>
        Effect.runPromise(operation(client)),
    } as HostConnection;

    return { host: answerHost(host), decisions };
  };

  test("a write's Approve names its scope, which an older Daemon needs (ENG-1628)", async () => {
    const { host, decisions } = daemon([originApproval("s1", "r1", "POST")]);

    expect(await sendAnswer([host], asked("approve", "POST /v1/items"))).toBe("sent");
    expect(decisions).toEqual([
      ApprovalDecision.cases.Allow.make({ remember: false, originScope: "reads-and-writes" }),
    ]);
  });

  test.each([
    ["another request is open", [originApproval("s1", "r2", "POST")], "approve", "settled"],
    ["the Host doesn't say what it asks", null, "approve", "failed"],
    ["Always here is asked of an origin", [originApproval("s1", "r1", "GET")], "always", "in-app"],
  ] as const)("nothing is sent when %s", async (_, open, reply, outcome) => {
    const { host, decisions } = daemon(open);

    expect(await sendAnswer([host], asked(reply, "GET /v1/items"), 50)).toBe(outcome);
    expect(decisions).toEqual([]);
    expect(unsentNotice(outcome, "Vega Studio")?.body).toContain("Open Polaris");
  });

  test("Always here still answers a command", async () => {
    const { host, decisions } = daemon([commandApproval("s1", "r1", "git push")]);

    expect(await sendAnswer([host], asked("always", "git push"))).toBe("sent");
    expect(decisions).toEqual([ApprovalDecision.cases.Allow.make({ remember: true })]);
  });

  test.each(["approve", "always", "deny"] as const)(
    "%s of a request the notification didn't show sends nothing (V-531)",
    async (reply) => {
      const { host, decisions } = daemon([commandApproval("s1", "r1", "npm publish --tag latest")]);

      for (const shown of ["Run ls", "npm publish", "npm publish --t…", "…", ""])
        expect(await sendAnswer([host], asked(reply, shown))).toBe("settled");
      expect(decisions).toEqual([]);
    }
  );

  test.each(["approve", "always"] as const)(
    "an older Daemon's cut command preview cannot %s (V-542)",
    async (reply) => {
      const title = "Run the tests ".repeat(48);

      const request = Schema.decodeUnknownSync(ApprovalRequest)({
        ...Schema.encodeSync(ApprovalRequest)(commandApproval("s1", "r1", title)),
        detail: "bun test",
        commandText: "bun test",
      });

      const { host, decisions } = daemon([request]);

      expect(await sendAnswer([host], asked(reply, `${title.slice(0, 599)}…`))).toBe("settled");
      expect(decisions).toEqual([]);
      expect(await sendAnswer([host], asked(reply, "bun test"))).toBe("sent");
    }
  );

  test.each<[string, Partial<ApprovalRequest>]>([
    ["the Harness didn't give the command (V-542)", { commandText: undefined, detail: "Tests" }],
    ["part of the command is hidden (V-547)", { textExact: false }],
    ["an older Daemon doesn't say whether part is hidden", { textExact: undefined }],
    ["it changes files (V-554)", { kind: "file-change" }],
  ])("the phone answers in the app when %s, whatever was offered", async (_, fields) => {
    const request = Schema.decodeUnknownSync(ApprovalRequest)({
      ...Schema.encodeSync(ApprovalRequest)(commandApproval("s1", "r1", "bun test")),
      ...fields,
    });

    const { host, decisions } = daemon([request]);

    for (const reply of ["approve", "always", "deny"] as const)
      expect(await sendAnswer([host], asked(reply, needsYouBody(request)))).toBe("in-app");
    expect(decisions).toEqual([]);
  });

  test("the phone refuses a tool's text with a text-direction mark (V-554)", async () => {
    const title = "Read \u202Egnp.a";
    const { host, decisions } = daemon([commandApproval("s1", "r1", title, AT, "tool")]);

    expect(await sendAnswer([host], asked("approve", title))).toBe("settled");
    expect(decisions).toEqual([]);
  });

  test.each([
    ["300 characters", "x".repeat(300), true],
    ["301 characters", "x".repeat(301), false],
    ["6 lines", "echo ok\n".repeat(5) + "echo done", true],
    ["7 lines", "echo ok\n".repeat(6) + "echo done", false],
    ["a control character", "echo\tok", false],
    ["a format character", "echo \u202Eok", false],
    ["a character that was replaced", "echo \uFFFDok", false],
  ] as const)(
    "the phone enforces the command push limit: %s (V-542)",
    async (_, command, allowed) => {
      const request = Schema.decodeUnknownSync(ApprovalRequest)({
        ...Schema.encodeSync(ApprovalRequest)(commandApproval("s1", "r1", command)),
        commandText: command,
      });

      const { host, decisions } = daemon([request]);
      const result = await sendAnswer([host], asked("approve", command));

      expect(result).toBe(allowed ? "sent" : "settled");
      expect(decisions).toHaveLength(allowed ? 1 : 0);
    }
  );

  const attach = Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(
      commandApproval("s1", "r1", "Profile Node process 42 for 5 s", AT, "tool")
    ),
    detail: "node app\npid 42",
    profileAttach: { pid: 42, command: "node app", runtime: "node", seconds: 5 },
  });

  test("an attach is approved or denied once from a push that names its process (P9-10)", async () => {
    const { host, decisions } = daemon([attach]);

    expect(await sendAnswer([host], asked("approve", needsYouBody(attach)))).toBe("sent");
    expect(await sendAnswer([host], asked("deny", needsYouBody(attach)))).toBe("sent");
    expect(await sendAnswer([host], asked("always", needsYouBody(attach)))).toBe("in-app");
    expect(await sendAnswer([host], asked("approve", attach.title))).toBe("settled");
    expect(decisions).toEqual([
      ApprovalDecision.cases.Allow.make({ remember: false }),
      ApprovalDecision.cases.Deny.make({ reason: null }),
    ]);
  });

  test.each([
    ["a secret", secretRequest("s1", "r1", "Tailscale key", "To join")],
    ["a question", question("s1", "r1", "Which base?", ["main"])],
  ])("a forged button on %s answers nothing, even with its words (V-531)", async (_, open) => {
    const { host, decisions } = daemon([open]);

    for (const reply of ["approve", "deny"] as const)
      expect(await sendAnswer([host], asked(reply, needsYouBody(open)))).toBe("in-app");
    expect(decisions).toEqual([]);
  });

  test("tapping the notice of an unsent answer opens the request's session", () => {
    expect(
      routeOf({
        actionIdentifier: DEFAULT_ACTION,
        category: null,
        body: null,
        userInfo: [requestData(asked("approve", "git push"))],
      })
    ).toEqual({ screen: "thread", hostId: "h1", sessionId: "s1" });
  });
});
