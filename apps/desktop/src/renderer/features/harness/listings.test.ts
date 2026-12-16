import { afterEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import {
  currentListing,
  fetchModels,
  listingKey,
  listingOf,
  listings,
  modelsStateOf,
  resetListings,
} from "./listings.ts";
import { ModelsView, modelsViewOf } from "./model/listing.ts";

afterEach(() => {
  standInBridge(null);
  resetListings();
});

const steers = {
  ok: true as const,
  value: {
    harness: "codex",
    models: [],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: true,
    access: { daybreak: "unknown" as const, cvp: "unknown" as const },
    fetchedAt: "2026-12-04T00:00:00.000Z",
  },
};

test("a failed refresh keeps the last listing's Models and abilities for every reader, and says it failed (06-11)", async () => {
  const bridge = installFakeBridge();
  const hostKey = "listings-refresh";

  bridge.answer("harness.models", () => steers);
  await fetchModels(hostKey, "codex", false);
  bridge.refuse("harness.models", { code: "NotFound", message: "Harness listing unavailable" });
  await fetchModels(hostKey, "codex", true);

  const entry = listings.getState()[listingKey(hostKey, "codex")];

  // useModelChange reads switchesModel here: a failed refresh must not turn a SetModel into a fork.
  expect(modelsStateOf(entry)).toMatchObject({
    switchesModel: true,
    steersAttachments: true,
    error: null,
    refreshError: "Harness listing unavailable",
    loading: false,
  });
  expect(listingOf(modelsStateOf(entry)).state).toBe("answered");
  expect(await currentListing(hostKey, "codex")).toMatchObject({ state: "answered" });
  const view = modelsViewOf({ blocked: undefined, entry });

  expect([ModelsView.$is("Listed")(view), view]).toMatchObject([
    true,
    { error: "Harness listing unavailable" },
  ]);
});

test("a first ask that fails says so to every reader, with nothing listed", async () => {
  const bridge = installFakeBridge();
  const hostKey = "listings-first-failure";

  bridge.refuse("harness.models", { code: "NotFound", message: "Harness listing unavailable" });
  await fetchModels(hostKey, "codex", false);
  const state = modelsStateOf(listings.getState()[listingKey(hostKey, "codex")]);

  expect(state).toMatchObject({
    models: [],
    switchesModel: false,
    error: "Harness listing unavailable",
    refreshError: null,
    loading: false,
  });
  expect(listingOf(state).state).toBe("failed");
});
