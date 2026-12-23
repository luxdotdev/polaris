import { type DaybreakAccess, ModelId, WorkspaceId } from "@polaris/protocol";
import { afterEach, expect, test } from "bun:test";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { liveProposer } from "../editor-inline/data/live.ts";
import { draftOf, setMessage } from "../editor/explorer/data/draft.ts";
import { stopSuggesting, suggest } from "../editor/explorer/data/suggest.ts";
import { drained } from "../session/drain.testing.ts";
import { fetchModels } from "./listings.ts";

afterEach(() => {
  standInBridge(null);
});

const DAYBREAK = "gpt-daybreak-blue-latest";

const DENIED = "Daybreak access isn't granted for this ChatGPT account";

const sol = {
  id: "gpt-6.1-sol",
  name: "GPT-6.1-Sol",
  description: null,
  efforts: [],
  defaultEffort: null,
  isDefault: true,
  security: false,
  gate: null,
};

const listing = (daybreak: DaybreakAccess) => ({
  ok: true as const,
  value: {
    harness: "codex",
    models:
      daybreak === "granted" ? [sol, { ...sol, id: DAYBREAK, gate: "daybreak" as const }] : [sol],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak, cvp: "unknown" as const },
    fetchedAt: "2026-12-04T00:00:00.000Z",
  },
});

let hosts = 0;

/** A Host whose Codex account had Daybreak, then lost it on a refresh. */
const revoked = async () => {
  hosts += 1;
  const hostKey = `feeds-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answer("harness.models", () => listing("granted"));
  await fetchModels(hostKey, "codex", false);
  bridge.answer("harness.models", () => listing("notGranted"));
  await fetchModels(hostKey, "codex", true);

  return { hostKey, bridge };
};

/** A Host whose Codex listing answers only when the test says. */
const deferred = () => {
  hosts += 1;
  const hostKey = `feeds-${hosts}`;
  const bridge = installFakeBridge();
  const answers: Array<(daybreak: DaybreakAccess) => void> = [];

  bridge.answer(
    "harness.models",
    () => new Promise((resolve) => answers.push((daybreak) => resolve(listing(daybreak))))
  );

  return { hostKey, bridge, answer: (daybreak: DaybreakAccess) => answers[0]?.(daybreak) };
};

const inlineRequest = {
  workspaceId: WorkspaceId.make("w1"),
  path: "src/auth.ts",
  content: "export const check = () => true;\n",
  selection: { from: 0, to: 10 },
  prompt: "Harden this",
  harness: "codex" as const,
  model: ModelId.make(DAYBREAK),
  effort: null,
};

const propose = (hostKey: string) => {
  const failed: Array<string> = [];

  const stop = liveProposer(hostKey, inlineRequest, {
    onDelta: () => undefined,
    onProposed: () => undefined,
    onFailed: (message) => failed.push(message),
  });

  return { failed, stop };
};

const proposals = (bridge: FakeBridge) => bridge.feeds("inline.propose").map((f) => f.input.model);

test("an inline proposal on Daybreak Blue after access is revoked asks nothing, saying why", async () => {
  const { hostKey, bridge } = await revoked();
  const { failed } = propose(hostKey);

  await drained();
  expect(proposals(bridge)).toEqual([]);
  expect(failed).toEqual([DENIED]);
});

test("an inline proposal waits for the listing, then asks on the granted Model", async () => {
  const { hostKey, bridge, answer } = deferred();

  propose(hostKey);
  expect(proposals(bridge)).toEqual([]);
  answer("granted");
  await drained();
  expect(proposals(bridge)).toEqual([DAYBREAK]);
});

test("a proposal cancelled while access is checked never asks", async () => {
  const { hostKey, bridge, answer } = deferred();

  propose(hostKey).stop();
  answer("granted");
  await drained();
  expect(proposals(bridge)).toEqual([]);
});

const place = (hostKey: string) => ({
  key: `${hostKey}\u0000c`,
  hostKey,
  workspaceId: "w1",
  root: "/w",
});

const daybreakChoice = { harness: "codex", model: DAYBREAK, effort: null };

const messages = (bridge: FakeBridge) =>
  bridge.feeds("commit.suggestMessage").map((f) => f.input.model);

test("Write a message on Daybreak Blue after access is revoked asks nothing and puts the message back", async () => {
  const { hostKey, bridge } = await revoked();
  const at = place(hostKey);

  setMessage(at.key, "wip");
  suggest(at, at.root, daybreakChoice);
  await drained();

  expect(messages(bridge)).toEqual([]);
  expect(draftOf(at.key).message).toBe("wip");
  expect(draftOf(at.key).suggestion).toEqual({
    kind: "failed",
    reason: "ModelAccessDenied",
    message: DENIED,
  });
});

test("Stop while access is checked puts the message back and never asks", async () => {
  const { hostKey, bridge, answer } = deferred();
  const at = place(hostKey);

  setMessage(at.key, "wip");
  suggest(at, at.root, daybreakChoice);
  stopSuggesting(at.key);
  answer("granted");
  await drained();

  expect(messages(bridge)).toEqual([]);
  expect(draftOf(at.key)).toMatchObject({ message: "wip", suggestion: { kind: "idle" } });
});
