import { afterEach, describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import {
  ApprovalDecision,
  Attachment,
  AttachmentId,
  RequestId,
  SessionId,
  TurnItem,
} from "@polaris/protocol";
import { Effect } from "effect";
import { polarisInstructions } from "../../constellation/skills/preamble.ts";
import { HarnessEvent } from "../HarnessDriver.ts";
import { expectCommandPreview } from "../approvalPreview.testing.ts";
import { rule, rulesetFor } from "./mapping.ts";
import { makeOpenCodeDriver, probeOpenCode } from "./OpenCodeDriver.ts";
import { openSession } from "./OpenCodeSession.ts";
import { events as eventsFor, readFixture } from "./testing/events.ts";
import { FAKE_SESSION_ID, type FakeServer, makeFakeServer } from "./testing/FakeServer.ts";
import {
  CWD,
  inboxIdOf,
  ofTag,
  onCleanup,
  promptOf,
  stopFakes,
  turnInput,
  withSession,
} from "./testing/FakeServer.ts";
import type { Payload } from "./protocol.ts";
import { shellFake, shPath } from "../testing/shellFake.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

const ev = eventsFor(FAKE_SESSION_ID);

const BASE = `/api/session/${FAKE_SESSION_ID}`;

afterEach(stopFakes);

const allow = ApprovalDecision.cases.Allow.make({ remember: false });

const BIG_PICKLE = {
  id: "big-pickle",
  providerID: "opencode",
  name: "Big Pickle",
  status: "active",
  enabled: true,
  variants: [],
  limit: { context: 200_000 },
};

const withBigPickle = (fake: FakeServer) =>
  fake.respond("GET /api/model", () => ({ data: [BIG_PICKLE] }));

/** A session never shows another's servers: the rule every ruleset ends with. */
const HIDE = rule("polaris_*", "deny");

const typeOf = (payload: Payload) => JSON.stringify(payload).match(/"type":"([^"]+)"/)?.[1];

const items = (events: ReadonlyArray<HarnessEvent>) =>
  ofTag(events, "ItemCompleted").map((e) => e.item);

const kinds = (events: ReadonlyArray<HarnessEvent>) => items(events).map((item) => item._tag);

describe("OpenCode driver", () => {
  test("a full Turn replayed from a real OpenCode 2.4.3 trace, with a command and an edit approval", async () => {
    const fixture = readFixture("approval-turn.jsonl");
    const sessionId = "ses_dcc899445ffeKqh8PBVeriGYgW";

    const asks = fixture.flatMap((e, index) => (typeOf(e) === "permission.asked" ? [index] : []));
    const [first = 0, second = 0] = asks;

    const { events, fake } = await withSession(
      ({ session, emit, waitFor, until, fake: server }) =>
        Effect.gen(function* () {
          yield* until(() => server.sent("GET /api/model").length > 0, "the Models' windows");
          yield* session.sendTurn(
            turnInput(
              "turn-1",
              "Run `echo approved-run`, then edit a.txt.",
              "opencode/big-pickle",
              "high"
            )
          );
          emit(...fixture.slice(0, first + 1));
          const command = yield* waitFor("ApprovalRequested");
          yield* session.respond(command.requestId, allow);
          emit(...fixture.slice(first + 1, second + 1));
          const edit = yield* waitFor("ApprovalRequested", (e) => e.kind === "file-change");
          yield* session.respond(edit.requestId, allow);
          emit(...fixture.slice(second + 1));
          yield* waitFor("TurnEnded");
        }),
      { sessionId, model: "opencode/big-pickle", effort: "high", setup: withBigPickle }
    );

    const base = `/api/session/${sessionId}`;

    expect(fake.sent("POST /api/session")[0]?.body).toEqual({
      location: { directory: CWD },
      permissions: [...rulesetFor("supervised"), HIDE],
      agent: "build",
      model: { providerID: "opencode", id: "big-pickle", variant: "high" },
    });
    // The session already runs on the Turn's Model, so nothing switches it.
    expect(fake.sent(`POST ${base}/model`)).toEqual([]);
    expect(promptOf(fake.sent(`POST ${base}/prompt`)[0]?.body)).toEqual({
      minted: true,
      text: "Run `echo approved-run`, then edit a.txt.",
    });

    const [command, edit] = ofTag(events, "ApprovalRequested");
    expect(command).toMatchObject({
      turnId: "turn-1",
      kind: "command",
      title: "echo approved-run",
    });

    if (command === undefined) throw new Error("the shell asked for approval");
    expectCommandPreview(command, "echo approved-run");
    expect(edit).toMatchObject({ turnId: "turn-1", kind: "file-change", title: "Edit a.txt" });
    expect(edit?.detail).toContain("+changed");
    expect(
      fake.sent(`POST ${base}/permission/per_23376724d001HTLR1rUKgRKyml/reply`)[0]?.body
    ).toEqual({ decision: "once" });

    // Polaris answered them itself, so their `permission.replied` is not a withdrawal.
    expect(ofTag(events, "ApprovalWithdrawn")).toEqual([]);
    expect(ofTag(events, "TurnStarted")).toEqual([]);
    expect(events[0]).toEqual(HarnessEvent.CursorAssigned({ cursor: sessionId }));
    expect(ofTag(events, "TitleSuggested")).toEqual([
      HarnessEvent.TitleSuggested({ title: "Run echo then edit a.txt" }),
    ]);

    const running = ofTag(events, "ItemUpdated").map((e) => e.item);
    expect(
      running.some((item) => TurnItem.guards.CommandExecution(item) && item.status === "running")
    ).toBe(true);

    expect(kinds(events)).toEqual([
      "Reasoning",
      "ToolCall",
      "CommandExecution",
      "FileChange",
      "AssistantMessage",
    ]);
    expect(items(events)).toMatchObject([
      { text: "The user wants a shell command, then an edit, then say done. Let me do it." },
      { name: "read", status: "completed" },
      {
        id: "call_d1ac4991fe9b435f9d80b16c",
        command: "echo approved-run",
        cwd: CWD,
        output: "approved-run\n",
        exitCode: 0,
        status: "completed",
      },
      { id: "call_d34d01b9b8354ed0ab714e3a", status: "completed" },
      { id: "msg_233767eb1001D62I4CmGXdz7VZ:text:0", text: "done" },
    ]);

    const change = items(events).find(TurnItem.guards.FileChange);
    expect(change?.changes.map((c) => [c.path, c.kind])).toEqual([
      [resolve(CWD, "a.txt"), "modify"],
    ]);
    expect(ofTag(events, "ItemDelta").map((e) => [e.itemId, e.text])).toContainEqual([
      "msg_233767eb1001D62I4CmGXdz7VZ:text:0",
      "done",
    ]);
    expect(ofTag(events, "TurnEnded")).toEqual([
      HarnessEvent.TurnEnded({
        turnId: turnInput("turn-1", "").turnId,
        status: "completed",
        error: null,
      }),
    ]);
    // Each model call's tokens, of big-pickle's window.
    expect(ofTag(events, "ContextUsed")).toEqual([
      HarnessEvent.ContextUsed({ usedTokens: 32_161, windowTokens: 200_000 }),
      HarnessEvent.ContextUsed({ usedTokens: 32_290, windowTokens: 200_000 }),
      HarnessEvent.ContextUsed({ usedTokens: 32_310, windowTokens: 200_000 }),
    ]);
    // Closing the session ends the stream cleanly.
    expect(events.at(-1)).toEqual(HarnessEvent.Exited({ error: null }));
  });

  test("Polaris's instructions are kept on the session, where OpenCode reads them each step", async () => {
    const { fake } = await withSession(() => Effect.void);

    const [put] = fake.sent(
      `PUT /api/experimental/session/${FAKE_SESSION_ID}/instructions/entries/polaris`
    );

    expect(put?.body).toEqual({ value: polarisInstructions({}) });
  });

  test("a Turn typed in the attached terminal is announced with its prompt; a message typed during it joins it", async () => {
    const { events } = await withSession(({ emit, waitFor }) =>
      Effect.gen(function* () {
        emit(
          ev.enqueued("msg_tui1", "what is in a.txt?"),
          ev.started(),
          ev.enqueued("msg_tui2", "and b.txt?"),
          ev.text("msg_a1", "hi"),
          ev.succeeded()
        );
        yield* waitFor("TurnEnded");
      })
    );

    const [started] = ofTag(events, "TurnStarted");
    expect(started?.prompt).toBe("what is in a.txt?");
    expect(kinds(events)).toEqual(["UserMessage", "AssistantMessage"]);
    expect(items(events)).toMatchObject([{ text: "and b.txt?" }, { text: "hi" }]);
    expect(ofTag(events, "TurnEnded")[0]).toMatchObject({
      turnId: started?.turnId,
      status: "completed",
    });
  });

  test("steer joins the Turn in flight with its image; no second Turn starts", async () => {
    const image = new Attachment({
      id: AttachmentId.make("att-1"),
      name: "shot.png",
      mimeType: "image/png",
      size: 3,
      hostPath: "/home/user/.polaris/attachments/att-1/shot.png",
      width: null,
      height: null,
    });

    const { events, fake } = await withSession(({ session, emit, waitFor, fake }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("turn-1", "start"));
        emit(ev.started());
        yield* session.steer("also check b.txt", [image]);
        emit(ev.delivered(inboxIdOf(fake.sent(`POST ${BASE}/prompt`)[1]?.body)));
        emit(ev.text("msg_a1", "ok"), ev.succeeded());
        yield* waitFor("TurnEnded");

        return yield* Effect.flip(session.steer("too late"));
      })
    );

    expect(promptOf(fake.sent(`POST ${BASE}/prompt`)[1]?.body)).toEqual({
      minted: true,
      text: "also check b.txt",
      files: [{ uri: "file:///home/user/.polaris/attachments/att-1/shot.png", name: "shot.png" }],
      delivery: "steer",
    });
    expect(ofTag(events, "TurnStarted")).toEqual([]);
    expect(ofTag(events, "TurnEnded")).toHaveLength(1);
    expect(kinds(events)[0]).toBe("UserMessage");
    expect(items(events)[0]).toMatchObject({ text: "also check b.txt" });
  });

  test("interrupt, replayed from a real trace: the Turn ends interrupted and its command failed", async () => {
    const fixture = readFixture("interrupt.jsonl");
    const sessionId = "ses_dcc893886ffeSrdd65jG9pD5oP";
    const called = fixture.findIndex((e) => typeOf(e) === "session.tool.progress");

    const { events, fake } = await withSession(
      ({ session, emit, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(turnInput("turn-1", "Run `sleep 30; echo never`."));
          emit(...fixture.slice(0, called + 1));
          yield* waitFor("ItemUpdated");
          yield* session.interrupt;
          emit(...fixture.slice(called + 1));
          yield* waitFor("TurnEnded");
        }),
      { sessionId }
    );

    expect(fake.sent(`POST /api/session/${sessionId}/interrupt`)).toHaveLength(1);
    expect(items(events).find(TurnItem.guards.CommandExecution)).toMatchObject({
      command: "sleep 30; echo never",
      status: "failed",
    });
    expect(ofTag(events, "TurnEnded")[0]).toMatchObject({ status: "interrupted", error: null });
  });

  test("an approval left open when its Turn ends is withdrawn: OpenCode sends no reply for it", async () => {
    const { events, result } = await withSession(({ session, emit, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("turn-1", "run it"));
        emit(ev.started(), ev.permission("per_1", "shell", ["rm -rf build"]));
        const approval = yield* waitFor("ApprovalRequested");
        emit(ev.interrupted());
        yield* waitFor("TurnEnded");

        return { approval, late: yield* Effect.flip(session.respond(approval.requestId, allow)) };
      })
    );

    expect(ofTag(events, "ApprovalWithdrawn")).toEqual([
      HarnessEvent.ApprovalWithdrawn({ requestId: result.approval.requestId }),
    ]);
    expect(result.late.message).toContain("may have been resolved");
  });

  test("an approval answered in the terminal is withdrawn; an unknown request is refused", async () => {
    const { events, result, fake } = await withSession(({ session, emit, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("turn-1", "run it"));
        emit(ev.started(), ev.permission("per_1", "shell", ["ls"]));
        const approval = yield* waitFor("ApprovalRequested");
        emit(ev.permissionReplied("per_1", "once"));
        yield* waitFor("ApprovalWithdrawn");

        return {
          approval,
          unknown: yield* Effect.flip(session.respond(RequestId.make("nope"), allow)),
        };
      })
    );

    expect(ofTag(events, "ApprovalWithdrawn")[0]?.requestId).toBe(result.approval.requestId);
    expect(result.unknown.message).toContain("No open OpenCode request");
    expect(fake.requests.some((r) => r.path.includes("/permission/per_1/reply"))).toBe(false);
  });

  test("questions, replayed from a real trace: each field is a question, answered by its own values", async () => {
    const fixture = readFixture("question.jsonl");
    const sessionId = "ses_dcc850e69ffeJ2tI3gB8pu79xm";
    const asked = fixture.findIndex((e) => typeOf(e) === "form.created");

    const { events, fake } = await withSession(
      ({ session, emit, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(turnInput("turn-1", "ask me"));
          emit(...fixture.slice(0, asked + 1));
          const question = yield* waitFor("ApprovalRequested");
          yield* session.respond(
            question.requestId,
            ApprovalDecision.cases.Answer.make({ text: "Red", answers: [["Red"], ["S", "M"]] })
          );
          emit(...fixture.slice(asked + 1));
          yield* waitFor("TurnEnded");
        }),
      { sessionId }
    );

    const [question] = ofTag(events, "ApprovalRequested");
    expect(question).toMatchObject({ kind: "question", title: "Which color do you prefer?" });
    expect(
      (question?.questions ?? []).map((q) => [
        q.header,
        q.multiSelect,
        q.options.map((o) => o.label),
      ])
    ).toEqual([
      ["Favorite color", false, ["Red", "Blue"]],
      ["Sizes", true, ["S", "M", "L"]],
    ]);
    expect(
      fake.sent(`POST /api/session/${sessionId}/form/frm_2337afc59001ZTwh78u6KUqjQ1/reply`)[0]?.body
    ).toEqual({ answer: { q0: "Red", q1: ["S", "M"] } });
    expect(ofTag(events, "ApprovalWithdrawn")).toEqual([]);
  });

  test("a question that is denied is cancelled; one answered elsewhere is withdrawn", async () => {
    const field = { key: "q0", type: "string", title: "Pick", description: "Which one?" };

    const { events, fake } = await withSession(({ session, emit, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("turn-1", "ask me"));
        emit(ev.started(), ev.form("frm_1", [field]));
        const first = yield* waitFor("ApprovalRequested");
        yield* session.respond(first.requestId, ApprovalDecision.cases.Deny.make({ reason: null }));
        emit(ev.form("frm_2", [field]));
        yield* waitFor("ApprovalRequested", (e) => e.requestId !== first.requestId);
        emit(ev.formReplied("frm_2"));
        yield* waitFor("ApprovalWithdrawn");
      })
    );

    expect(fake.sent(`DELETE ${BASE}/form/frm_1`)).toHaveLength(1);
    expect(ofTag(events, "ApprovalWithdrawn")).toHaveLength(1);
  });

  test("resume rejoins a Turn running in the terminal, with its pending approval and question", async () => {
    const { events, fake } = await withSession(
      ({ emit, waitFor }) =>
        Effect.gen(function* () {
          yield* waitFor("ApprovalRequested", (e) => e.kind === "question");
          emit(ev.text("msg_a1", "done"), ev.succeeded());
          yield* waitFor("TurnEnded");
        }),
      {
        resumeCursor: FAKE_SESSION_ID,
        permissionMode: "auto",
        setup: (fake) => {
          fake.respond("GET /api/session/active", () => ({
            data: { [FAKE_SESSION_ID]: { type: "running" } },
          }));
          fake.respond(`GET ${BASE}/permission`, () => ({
            data: [
              { id: "per_9", sessionID: FAKE_SESSION_ID, action: "shell", resources: ["make"] },
            ],
          }));
          fake.respond(`GET ${BASE}/form`, () => ({
            data: [
              {
                id: "frm_9",
                sessionID: FAKE_SESSION_ID,
                title: "Questions",
                fields: [{ key: "q0", type: "string", description: "Which target?" }],
              },
            ],
          }));
        },
      }
    );

    expect(fake.sent("POST /api/session")).toEqual([]);
    expect(fake.sent(`PATCH ${BASE}`)[0]?.body).toEqual({
      permissions: [...rulesetFor("auto"), HIDE],
    });
    expect(fake.sent(`POST ${BASE}/agent`)[0]?.body).toEqual({ agent: "build" });
    expect(events[0]).toEqual(HarnessEvent.CursorAssigned({ cursor: FAKE_SESSION_ID }));

    const [started] = ofTag(events, "TurnStarted");
    expect(started?.prompt).toBeNull();
    expect(
      ofTag(events, "ApprovalRequested").map((e): ReadonlyArray<string> => [
        e.turnId,
        e.kind,
        e.title,
      ])
    ).toEqual([
      [String(started?.turnId), "command", "make"],
      [String(started?.turnId), "question", "Which target?"],
    ]);
    expect(ofTag(events, "TurnEnded")[0]).toMatchObject({ turnId: started?.turnId });
  });

  test("a provider error, replayed from a real trace, fails the Turn with an Error item", async () => {
    const sessionId = "ses_dcc81736cffeQaqMt39P1QwE1K";

    const { events } = await withSession(
      ({ session, emit, waitFor }) =>
        Effect.gen(function* () {
          yield* session.sendTurn(turnInput("turn-1", "hi"));
          emit(...readFixture("error.jsonl"));
          yield* waitFor("TurnEnded");
        }),
      { sessionId }
    );

    expect(kinds(events)).toEqual(["Error"]);
    expect(items(events)).toMatchObject([{ message: "Model unavailable: opencode/no-such-model" }]);
    expect(ofTag(events, "TurnEnded")[0]).toMatchObject({
      status: "failed",
      error: "Model unavailable: opencode/no-such-model",
    });
  });

  test("the stream is the whole server's: another session's events change nothing", async () => {
    const other = eventsFor("ses_other");

    const { events } = await withSession(({ session, emit, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("turn-1", "go"));
        emit(
          other.started(),
          other.renamed("Someone else's"),
          other.permission("per_x", "shell", ["ls"]),
          other.text("msg_o", "not yours"),
          other.succeeded(),
          ev.started(),
          ...ev.toolCalled("call_1", "edit", { path: `${CWD}/a.txt` }),
          ev.toolFailed("call_1", "permission.rejected", "The user rejected this"),
          ev.succeeded()
        );
        yield* waitFor("TurnEnded");
      })
    );

    expect(ofTag(events, "TitleSuggested")).toEqual([]);
    expect(ofTag(events, "ApprovalRequested")).toEqual([]);
    expect(kinds(events)).toEqual(["FileChange"]);
    expect(items(events)).toMatchObject([{ status: "declined" }]);
  });

  test("permission modes replace the session's ruleset; plan mode runs OpenCode's plan agent", async () => {
    const { fake } = await withSession(({ session }) =>
      Effect.gen(function* () {
        yield* session.setPermissionMode("plan");
        yield* session.setPermissionMode("full-access");
      })
    );

    expect(fake.sent(`PATCH ${BASE}`).map((r) => r.body)).toEqual([
      { permissions: [...rulesetFor("plan"), HIDE] },
      { permissions: [...rulesetFor("full-access"), HIDE] },
    ]);
    expect(fake.sent(`POST ${BASE}/agent`).map((r) => r.body)).toEqual([
      { agent: "plan" },
      { agent: "build" },
    ]);
    // Full access asks about nothing, and still shows no other session's Polaris tools.
    expect(fake.decide("shell", "rm -rf /")).toBe("allow");
    expect(fake.decide("polaris_0123456789ab_claim")).toBe("deny");
  });

  test("a Turn on another Model switches the session's; one Turn at a time; a bad Model id is refused", async () => {
    const { fake, result } = await withSession(({ session, emit, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("turn-1", "a", "openrouter/x-ai/grok", "high"));
        const busy = yield* Effect.flip(session.sendTurn(turnInput("turn-2", "b")));
        emit(ev.started(), ev.succeeded());
        yield* waitFor("TurnEnded");
        yield* session.sendTurn(turnInput("turn-3", "c", "openrouter/x-ai/grok", "high"));
        emit(ev.started(), ev.succeeded());
        yield* waitFor("TurnEnded", (e) => e.turnId === "turn-3");
        const bad = yield* Effect.flip(session.sendTurn(turnInput("turn-4", "d", "no-slash")));

        return { busy, bad };
      })
    );

    expect(fake.sent(`POST ${BASE}/model`).map((r) => r.body)).toEqual([
      { model: { providerID: "openrouter", id: "x-ai/grok", variant: "high" } },
    ]);
    expect(result.busy.message).toContain("already in progress");
    expect(result.bad.message).toContain("isn't an OpenCode Model id");
    expect(fake.sent(`POST ${BASE}/prompt`)).toHaveLength(2);
  });

  test("a server that goes away ends the session with an error", async () => {
    const { events } = await withSession(({ fake, waitFor }) =>
      Effect.gen(function* () {
        fake.dropEvents();
        yield* waitFor("Exited");
      })
    );

    expect(ofTag(events, "Exited")).toEqual([
      HarnessEvent.Exited({ error: "the OpenCode server closed the connection" }),
    ]);
  });

  test("resuming a session OpenCode no longer has fails; the terminal attaches without the password on argv", async () => {
    const fake = makeFakeServer();
    onCleanup(fake.stop);
    fake.respond(`GET ${BASE}`, () => new Response("{}", { status: 404 }));

    const open = (resumeCursor: string | null) =>
      openSession(
        { server: fake.asServer("/home/user/.polaris/opencode-server.password") },
        {
          sessionId: SessionId.make("s1"),
          cwd: CWD,
          permissionMode: "supervised",
          model: null,
          effort: null,
          resumeCursor,
        }
      );

    const failed = await Effect.runPromise(Effect.flip(Effect.scoped(open(FAKE_SESSION_ID))));
    expect(failed.message).toContain("404");

    const argv = await Effect.runPromise(
      Effect.scoped(Effect.flatMap(open(null), (session) => session.terminalCommand))
    );

    expect(argv).toEqual([
      "/bin/sh",
      "-c",
      'OPENCODE_PASSWORD="$(cat "$1")" exec "$2" --server "$3" --session "$4" "$5"',
      "opencode-attach",
      "/home/user/.polaris/opencode-server.password",
      "/usr/local/bin/opencode",
      fake.url,
      FAKE_SESSION_ID,
      CWD,
    ]);
    expect(argv.join(" ")).not.toContain(fake.password);
  });
});

describe("OpenCode Models and probe", () => {
  test("listModels waits for the catalogue; a Model's settings and keys are never read", async () => {
    const fake = makeFakeServer();
    onCleanup(fake.stop);
    let asked = 0;

    fake.respond("GET /api/model", () => ({
      // The first listing of a directory is empty while OpenCode loads it.
      data:
        ++asked === 1
          ? []
          : [
              BIG_PICKLE,
              {
                id: "gpt-5.5",
                providerID: "openai",
                name: "GPT-5.5",
                status: "active",
                enabled: true,
                settings: { apiKey: "sk-secret" },
                variants: [{ id: "low" }, { id: "high", settings: { apiKey: "sk-secret" } }],
              },
              { id: "gpt-4", providerID: "openai", name: "GPT-4", status: "deprecated" },
              { id: "off", providerID: "openai", name: "Off", status: "active", enabled: false },
            ],
    }));
    fake.respond("GET /api/provider", () => ({
      data: [
        { id: "opencode", name: "OpenCode Zen" },
        { id: "openai", name: "OpenAI", settings: { apiKey: "sk-secret" } },
      ],
    }));
    fake.respond("GET /api/model/default", () => ({
      data: { id: "gpt-5.5", providerID: "openai" },
    }));
    const dir = newTempDir("polaris-opencode-models-");
    onCleanup(() => removeTempDir(dir));

    const models = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const driver = yield* makeOpenCodeDriver({
            opencodePath: () => null,
            server: fake.asServer(),
            modelsDirectory: dir,
          });

          return yield* driver.listModels ?? Effect.succeed([]);
        })
      )
    );

    expect(fake.sent("GET /api/model")[0]?.directory).toBe(dir);
    expect(models.map((m) => [m.id, m.name, m.efforts, m.isDefault])).toEqual([
      ["opencode/big-pickle", "Big Pickle (OpenCode Zen)", [], false],
      ["openai/gpt-5.5", "GPT-5.5 (OpenAI)", ["low", "high"], true],
    ]);
    expect(JSON.stringify(models)).not.toContain("sk-secret");
  });

  test("probe runs --version only, with throwaway XDG directories", async () => {
    const dir = newTempDir("polaris-opencode-probe-test-");
    onCleanup(() => removeTempDir(dir));

    const bin = shellFake(
      dir,
      "opencode",
      `echo "$@|$XDG_DATA_HOME" >> "${shPath(dir)}/calls"\necho "opencode v2.4.3"`
    );

    const probe = await Effect.runPromise(probeOpenCode(bin));

    expect(probe).toEqual({ available: true, version: "2.4.3", detail: bin });
    const [call] = (await Bun.file(join(dir, "calls")).text()).trim().split("\n");
    expect(call?.startsWith("--version|")).toBe(true);
    expect(call).toContain("polaris-opencode-probe-");
    expect(await Effect.runPromise(probeOpenCode(null))).toMatchObject({ available: false });
  });
});

test("OpenCode asks per Browser tool, not per gateway, and only sends once", async () => {
  const action = "polaris_browser_5e551011aaaa_call";

  const call = (id: string, tool: string) => {
    const permission = ev.permission(id, action, ["*"]);

    return [
      ...ev.toolCalled(id, action, { calls: [{ tool: `polaris_browser.${tool}` }] }),
      {
        ...permission,
        data: { ...permission.data, source: { type: "tool", id, messageID: "msg_a" } },
      },
    ];
  };

  const { fake, events } = await withSession(
    ({ session, emit, waitFor }) =>
      Effect.gen(function* () {
        yield* session.sendTurn(turnInput("t", "browse"));
        emit(ev.started(), ...call("first", "open"));
        const first = yield* waitFor("ApprovalRequested");
        expect(first.title).toBe("polaris_browser.open");
        yield* session.respond(
          first.requestId,
          ApprovalDecision.cases.Allow.make({ remember: true })
        );
        emit(ev.toolSuccess("first", "ok"), ...call("second", "open"), ...call("third", "click"));
        const third = yield* waitFor("ApprovalRequested", (e) => e.requestId !== first.requestId);
        expect(third.title).toBe("polaris_browser.click");
      }),
    {
      deps: {
        browser: { forSession: () => Effect.succeed({ command: "browser", args: [], env: {} }) },
      },
    }
  );

  expect(items(events)[0]).toMatchObject({ mcp: { server: "polaris_browser", tool: "open" } });

  for (const id of ["first", "second"])
    expect(fake.sent(`POST ${BASE}/permission/${id}/reply`)[0]?.body).toEqual({ decision: "once" });
});

test("an unresolved Browser permission is rejected even before hosting resumes", async () => {
  const { fake } = await withSession(({ session, emit, waitFor }) =>
    Effect.gen(function* () {
      yield* session.sendTurn(turnInput("t", "browse"));
      emit(ev.started(), ev.permission("unresolved", "polaris_browser_5e551011aaaa_call", ["*"]));
      const ask = yield* waitFor("ApprovalRequested");
      yield* session.respond(ask.requestId, ApprovalDecision.cases.Allow.make({ remember: true }));
    })
  );

  expect(fake.sent(`POST ${BASE}/permission/unresolved/reply`)[0]?.body).toMatchObject({
    decision: "reject",
  });
});
