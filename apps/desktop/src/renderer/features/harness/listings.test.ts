import { afterEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { fetchModels, listingKey, listings, modelsStateOf } from "./listings.ts";
import { ModelsView, modelsViewOf } from "./model/listing.ts";

afterEach(() => standInBridge(null));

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

test("a failed refresh keeps the picker's list but tells every other reader it failed (06-11)", async () => {
  const bridge = installFakeBridge();
  const hostKey = "listings-refresh";

  bridge.answer("harness.models", () => steers);
  await fetchModels(hostKey, "codex", false);
  bridge.refuse("harness.models", { code: "NotFound", message: "Harness listing unavailable" });
  await fetchModels(hostKey, "codex", true);

  const entry = listings.getState()[listingKey(hostKey, "codex")];

  expect(modelsStateOf(entry)).toMatchObject({
    steersAttachments: false,
    error: "Harness listing unavailable",
    loading: false,
  });
  const view = modelsViewOf({ blocked: undefined, entry });

  expect([ModelsView.$is("Listed")(view), view]).toMatchObject([
    true,
    { error: "Harness listing unavailable" },
  ]);
});
