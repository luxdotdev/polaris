import "../../test/dom.testing.ts";
import {
  type AgentSession,
  type Capability,
  type Command,
  type DaybreakAccess,
  ModelId,
  SessionId,
  TurnId,
  WorkspaceId,
} from "@polaris/protocol";
import { dismissToast } from "@polaris/ui";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { Commands, newSessionId, Placement } from "../../commands.ts";
import { hostModel, hostView } from "../../routes/fixtures.testing.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { openAsSession } from "../editor-inline/data/openAsSession.ts";
import { dispatch } from "../session/dispatch.ts";
import { forkCommand } from "../session/model/intent.ts";
import { startAgent } from "../traces/ui/setup/actions.ts";
import { fetchModels } from "./listings.ts";
import { useHarnessModels, resetLive } from "./live.ts";
import { connectModelGate } from "./sendGate.ts";

afterEach(() => {
  cleanup();
  resetLive();
  standInBridge(null);
  connectModelGate(null);

  // Traces setup and Open as session toast their refusals; Sonner keeps them across files.
  dismissToast();
});

/** The send boundary without the toast `send` shows: whether the command went out. */
const send = async (hostKey: string, command: Command, _title: string) =>
  (await dispatch(hostKey, command)).ok;

const DAYBREAK = "gpt-daybreak-blue-latest";

const SOL = {
  id: "gpt-6.1-sol",
  name: "GPT-6.1-Sol",
  description: null,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  isDefault: true,
  security: false,
  gate: null,
};

const listing = (harness: string, daybreak: DaybreakAccess, cvp: "granted" | "unknown") => ({
  harness,
  // codex/models.ts leaves Daybreak Blue out of a catalog that hasn't granted it.
  models:
    daybreak === "granted" ? [SOL, { ...SOL, id: DAYBREAK, gate: "daybreak" as const }] : [SOL],
  switchesModel: true,
  backgroundsCommands: false,
  stopsSubagents: false,
  runsShellCommands: false,
  steersAttachments: false,
  access: { daybreak, cvp },
  fetchedAt: "2026-12-04T00:00:00.000Z",
});

let hosts = 0;

/** A Host with one Codex session on `model`, its Models answering with `daybreak` access. */
const host = (
  daybreak: DaybreakAccess,
  model: string | null = DAYBREAK,
  onDaybreak = false,
  capabilities: ReadonlyArray<Capability> = []
) => {
  hosts += 1;
  const hostKey = `boundary-${hosts}`;
  const bridge = installFakeBridge();
  const base = hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]);
  const entry = base.sessions.get("s1");

  if (entry === undefined) throw new Error("the fixture has a session");

  const session: AgentSession = {
    ...entry.session,
    harness: "codex",
    model,
    effort: "high",
    daybreak: onDaybreak,
  };

  bridge.answer("harness.models", (input) => ({
    ok: true,
    value: listing(input.harness, input.harness === "codex" ? daybreak : "unknown", "unknown"),
  }));
  bridge.answerOk("dispatch", { sequence: null });

  const view = hostView(hostKey);

  connectModelGate(
    createStore<AppState>(() => ({
      ...initialState,
      hosts: [{ ...view, status: { ...view.status, capabilities: [...capabilities] } }],
      hostModels: {
        [hostKey]: { ...base, sessions: new Map([["s1", { ...entry, session }]]) },
      },
    }))
  );

  return { hostKey, bridge, session };
};

/** What reached the Daemon: each command's tag and the Model it named. */
const dispatched = (bridge: FakeBridge): ReadonlyArray<ReadonlyArray<string | null>> =>
  bridge
    .sent("dispatch")
    .map(({ command }) => [command._tag, "model" in command ? command.model : null]);

const settle = () =>
  act(async () => {
    await Bun.sleep(5);
  });

test.each([
  ["notGranted", []],
  ["granted", [["StartSession", DAYBREAK]]],
] as const)(
  "Traces setup copying a session's Daybreak Blue, %s, sends %j",
  async (daybreak, sent) => {
    const { hostKey, bridge, session } = host(daybreak);

    const started = await startAgent(
      { hostKey, workspaceId: "w1", session, placement: Placement.InPlace() },
      "Set up tracing"
    );

    expect(started === null).toBe(sent.length === 0);
    expect(dispatched(bridge)).toEqual(sent);
  }
);

const fork = (hostKey: string, harness: string, model: string | null) =>
  send(
    hostKey,
    forkCommand({
      sessionId: newSessionId(),
      fromSessionId: SessionId.make("s1"),
      fromTurnId: TurnId.make("t1"),
      harness,
      model: model === null ? null : ModelId.make(model),
      effort: null,
    }),
    "Couldn't fork"
  );

test("a Fork that keeps its parent's Daybreak Blue is refused when the account isn't granted it", async () => {
  const { hostKey, bridge } = host("notGranted");

  expect(await fork(hostKey, "codex", null)).toBe(false);
  expect(dispatched(bridge)).toEqual([]);
});

test("the same Fork onto a Model the account can run, or onto another Harness, is sent", async () => {
  const { hostKey, bridge } = host("notGranted");

  expect(await fork(hostKey, "codex", SOL.id)).toBe(true);
  expect(await fork(hostKey, "claude", null)).toBe(true);
  expect(dispatched(bridge)).toEqual([
    ["ForkSession", SOL.id],
    ["ForkSession", null],
  ]);
});

test("Open as session from an inline edit with a refused Model starts nothing", async () => {
  const { hostKey, bridge } = host("notGranted", null);

  bridge.refuse("attachments.stage", { code: "Unsupported", message: "not in this test" });
  bridge.answerOk("settings.getSessionDefaults", {});

  const started = await openAsSession(
    hostKey,
    {
      workspaceId: WorkspaceId.make("w1"),
      path: "src/auth.ts",
      content: "export const check = () => true;\n",
      selection: { from: 0, to: 10 },
      prompt: "Harden this",
      harness: "codex",
      model: ModelId.make(DAYBREAK),
      effort: null,
    },
    null,
    null
  );

  expect(started).toBeNull();
  expect(dispatched(bridge)).toEqual([]);
});

test("Claude Code's mythos alias isn't sent from an account whose listing didn't grant CVP", async () => {
  const { hostKey, bridge } = host("unknown", null);

  const start: Command = Commands.StartSession({
    sessionId: newSessionId(),
    workspaceId: WorkspaceId.make("w1"),
    harness: "claude",
    placement: Placement.InPlace(),
    permissionMode: "auto",
    model: ModelId.make("mythos"),
    effort: null,
    prompt: "Audit",
    attachments: [],
  });

  expect(await send(hostKey, start, "Couldn't start the session")).toBe(false);
  expect(dispatched(bridge)).toEqual([]);
});

test("a command carrying no gated Model goes straight out, without asking for the Models", async () => {
  const { hostKey, bridge } = host("notGranted", SOL.id);

  await send(
    hostKey,
    Commands.SetModel({
      sessionId: SessionId.make("s1"),
      model: ModelId.make(SOL.id),
      effort: null,
    }),
    "Couldn't switch"
  );
  expect(dispatched(bridge)).toEqual([["SetModel", SOL.id]]);
  expect(bridge.sent("harness.models")).toEqual([]);
});

const switchToDaybreak = (hostKey: string) =>
  send(
    hostKey,
    Commands.SetModel({
      sessionId: SessionId.make("s1"),
      model: ModelId.make(DAYBREAK),
      effort: null,
    }),
    "Couldn't switch"
  );

test.each([
  ["granted", "notGranted", []],
  ["notGranted", "granted", [["SetModel", DAYBREAK]]],
] as const)(
  "Daybreak %s, then %s on a refresh from another picker: every reader and the send see it",
  async (before, after, sent) => {
    const { hostKey, bridge } = host(before, SOL.id);
    const composer = renderHook(() => useHarnessModels(hostKey, "codex"));
    const forkPicker = renderHook(() => useHarnessModels(hostKey, "codex"));

    await settle();
    bridge.answerOk("harness.models", listing("codex", after, "unknown"));
    await act(async () => {
      forkPicker.result.current.refresh();
      await Bun.sleep(5);
    });

    expect(composer.result.current.access.daybreak).toBe(after);
    await switchToDaybreak(hostKey);
    expect(dispatched(bridge)).toEqual(sent);
  }
);

test.each([
  ["before", [1, 0]],
  ["after", [0, 1]],
] as const)("a waiting send decides on a refresh answered %s its listing", async (_, order) => {
  const { hostKey, bridge } = host("granted", SOL.id);
  const answers: Array<(daybreak: DaybreakAccess) => void> = [];

  bridge.answer(
    "harness.models",
    (input) =>
      new Promise((resolve) =>
        answers.push((daybreak) =>
          resolve({ ok: true, value: listing(input.harness, daybreak, "unknown") })
        )
      )
  );

  // The send waits on the first listing; a refresh starts before it answers and finds no access.
  const sending = switchToDaybreak(hostKey);

  await Bun.sleep(1);
  void fetchModels(hostKey, "codex", true);
  await Bun.sleep(1);

  for (const at of order) {
    answers[at]?.(at === 0 ? "granted" : "notGranted");
    await Bun.sleep(1);
  }

  expect(await sending).toBe(false);
  expect(dispatched(bridge)).toEqual([]);
});

/** A Host whose Codex lists Daybreak per Model (ADR 0147); its session `s1` runs with Daybreak. */
const daybreakHost = (
  daybreak: DaybreakAccess,
  capabilities: ReadonlyArray<Capability> = ["session.daybreak"]
) => {
  const { hostKey, bridge, session } = host(daybreak, "gpt-6-sol", true, capabilities);

  bridge.answer("harness.models", (input) => ({
    ok: true,
    value: {
      ...listing(input.harness, daybreak, "unknown"),
      models: [
        {
          ...SOL,
          id: "gpt-6-sol",
          daybreak: daybreak === "granted" ? "available" : "enrollmentRequired",
        },
        { ...SOL, id: "gpt-6.3-astra", isDefault: false, daybreak: "unavailable" },
      ],
    },
  }));

  return { hostKey, bridge, session };
};

const start = (hostKey: string, daybreak: boolean, model = "gpt-6-sol") =>
  send(
    hostKey,
    Commands.StartSession({
      sessionId: newSessionId(),
      workspaceId: WorkspaceId.make("w1"),
      harness: "codex",
      placement: Placement.InPlace(),
      permissionMode: "supervised",
      model: ModelId.make(model),
      effort: null,
      prompt: "hi",
      attachments: [],
      daybreak,
    }),
    "Couldn't start the session"
  );

test.each([
  ["notGranted", true, []],
  ["notGranted", false, [["StartSession", "gpt-6-sol"]]],
  ["granted", true, [["StartSession", "gpt-6-sol"]]],
] as const)("a start on %s with Daybreak %p sends %j", async (access, daybreak, sent) => {
  const { hostKey, bridge } = daybreakHost(access);

  await start(hostKey, daybreak);
  expect(dispatched(bridge)).toEqual(sent);
});

test("a switch without a Daybreak keeps the session's, so a Model that doesn't take it is refused", async () => {
  const { hostKey, bridge } = daybreakHost("granted");

  const astra = {
    sessionId: SessionId.make("s1"),
    model: ModelId.make("gpt-6.3-astra"),
    effort: null,
  };

  expect(await send(hostKey, Commands.SetModel(astra), "Couldn't switch")).toBe(false);
  expect(
    await send(hostKey, Commands.SetModel({ ...astra, daybreak: false }), "Couldn't switch")
  ).toBe(true);
  expect(dispatched(bridge)).toEqual([["SetModel", "gpt-6.3-astra"]]);
});

test.each([
  ["a Daybreak Red id", "gpt-daybreak-red-latest", "granted"],
  [
    "a provider-prefixed Daybreak Blue id, without access",
    "openai/gpt-daybreak-blue-latest",
    "notGranted",
  ],
  ["a Daybreak Blue id in another case, without access", "Daybreak-Blue", "notGranted"],
] as const)("%s is checked before it is sent, and refused", async (_, model, access) => {
  const { hostKey, bridge } = daybreakHost(access);

  expect(await start(hostKey, false, model)).toBe(false);
  expect(dispatched(bridge)).toEqual([]);
});

test("Daybreak is never sent to a Host whose Daemon doesn't take it", async () => {
  const { hostKey, bridge } = daybreakHost("granted", []);

  expect(await start(hostKey, true)).toBe(false);
  expect(await start(hostKey, false)).toBe(true);
  expect(
    bridge.sent("dispatch").map(({ command }) => "daybreak" in command && command.daybreak)
  ).toEqual([false]);
});

test("Traces setup copies the shown session's Daybreak into the new session", async () => {
  const { hostKey, bridge, session } = daybreakHost("granted");

  await startAgent(
    { hostKey, workspaceId: "w1", session, placement: Placement.InPlace() },
    "Set up tracing"
  );
  expect(
    bridge.sent("dispatch").map(({ command }) => ("daybreak" in command ? command.daybreak : null))
  ).toEqual([true]);
});
