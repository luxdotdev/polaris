import { describe, expect, test } from "bun:test";
import {
  HarnessModels,
  type HarnessKind,
  Model,
  ModelId,
  SessionId,
  Timestamp,
} from "@polaris/protocol";
import { cardCaption } from "./cards.ts";
import { lastUsedModel, type SheetHost, startCommand } from "./model.ts";
import { awaitingModel, modelListing, startModel } from "./modelListing.ts";
import { blockerOf, sendBlocker, startChoicesOf } from "./start.ts";

const model = (id: string, name: string, isDefault = false) =>
  Model.make({
    id: ModelId.make(id),
    name,
    description: null,
    efforts: [],
    defaultEffort: null,
    isDefault,
  });

const CLAUDE = [model("opus", "Opus 5.5", true), model("sonnet", "Sonnet 5.5")];

const listed = (harness: HarnessKind, models: ReadonlyArray<Model>) =>
  HarnessModels.make({
    harness,
    models: [...models],
    switchesModel: true,
    backgroundsCommands: false,
    runsShellCommands: false,
    fetchedAt: Timestamp.make("2026-12-15T09:00:00Z"),
  });

/** A Host whose last Claude Code session ran Sonnet. */
const host = (hostId: string): SheetHost => ({
  hostId,
  hostName: "mac-studio",
  connected: true,
  state: "connected",
  latencyMs: 4,
  route: null,
  homeDir: null,
  workspaces: [],
  sessions: [
    { workspaceId: "w1", harness: "claude", model: "sonnet", updatedAt: "2026-12-14T09:00:00Z" },
  ],
  capabilities: [],
});

/** `harness.models` that answers when told to, counting each ask. */
const fakeApi = () => {
  const asked: Array<string> = [];
  const pending: Array<() => void> = [];

  return {
    asked,
    answerAll: async () => {
      for (const answer of pending.splice(0)) answer();
      await Promise.resolve();
      await Promise.resolve();
    },
    models: (hostId: string, harness: HarnessKind) => {
      asked.push(`${hostId}/${harness}`);

      return new Promise<HarnessModels>((resolve) =>
        pending.push(() => resolve(listed(harness, harness === "claude" ? CLAUDE : [])))
      );
    },
  };
};

const claudeOption = { kind: "claude", status: "ready" } as const;

describe("a card names the Model a tap selects and Send dispatches", () => {
  test("an unselected card shows the last-used Model, which StartSession carries", async () => {
    const api = fakeApi();
    const on = host("card-host");
    const listing = modelListing(api);

    listing.ensure(on.hostId, ["claude"]);
    await api.answerAll();

    const resolved = startModel(
      listing.get(on.hostId, "claude"),
      lastUsedModel(on, "claude"),
      undefined
    );

    expect(cardCaption(claudeOption, listing.get(on.hostId, "claude").models, resolved)).toBe(
      "Sonnet 5.5"
    );

    const choices = startChoicesOf({
      sessionId: SessionId.make("s1"),
      target: { hostId: on.hostId, workspaceId: "w1" },
      host: on,
      choice: { harness: "claude", model: resolved, effort: null },
      permission: { mode: "auto" },
      prompt: "Fix the relay",
      newWorktree: false,
      attachments: [],
    });

    expect(choices === null ? null : startCommand(choices)).toMatchObject({ model: "sonnet" });
  });

  test("the sheet's pick, the default included, wins over the last-used Model", () => {
    const listing = { models: CLAUDE, answered: true };

    expect(startModel(listing, "sonnet", null)).toBeNull();
    expect(startModel(listing, "sonnet", CLAUDE[0])?.id).toBe(ModelId.make("opus"));
  });

  test("while the listing is on its way, Send waits and says why rather than start on the default", async () => {
    const api = fakeApi();
    const on = host("loading-host");
    const listing = modelListing(api);

    listing.ensure(on.hostId, ["claude"]);
    const last = lastUsedModel(on, "claude");
    const loading = listing.get(on.hostId, "claude");

    const choice = (waiting: boolean) =>
      ({
        load: {
          kind: "loaded",
          options: [{ ...claudeOption, name: "Claude Code", startable: true, permissionModes: [] }],
          notReady: [],
        },
        harness: "claude",
        awaitingModel: waiting,
      }) as const;

    expect(awaitingModel(loading, last, undefined)).toBe(true);
    const why = sendBlocker(on, "Fix the relay", choice(true), false);

    expect(blockerOf({ host: on, choice: choice(true), why })).toEqual({
      kind: "line",
      line: "Checking models…",
    });

    await api.answerAll();
    expect(awaitingModel(listing.get(on.hostId, "claude"), last, undefined)).toBe(false);
  });
});

test("keyboard show and hide ask the Host for no Model listing again", async () => {
  const api = fakeApi();
  const listing = modelListing(api);

  // The cards' Harnesses, then the chosen one's, then the cards again after the keyboard hides.
  const rounds: ReadonlyArray<ReadonlyArray<HarnessKind>> = [
    ["claude", "codex"],
    ["claude"],
    ["claude", "codex"],
  ];

  for (const kinds of rounds) listing.ensure("toggle-host", kinds);
  await api.answerAll();
  listing.ensure("toggle-host", ["claude", "codex"]);

  expect(api.asked).toEqual(["toggle-host/claude", "toggle-host/codex"]);
});
