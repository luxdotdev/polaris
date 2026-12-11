import "../../../test/dom.testing.ts";
import { ManagedServerPhase, type ManagedServerStatus } from "@polaris/protocol";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Result } from "../../../../shared/api.ts";
import {
  DEFAULT_PREDICTION_PREFERENCES,
  type PredictionPreferences,
  predictionPreferenceView,
} from "../../../../shared/predictionPlacement.ts";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { managedKey, predictionStore } from "../../editor/prediction/store.ts";
import { resetModelWell } from "./managedView.ts";
import { ManagedModel } from "./ManagedModel.tsx";

const KEY = managedKey("local", "client");

const status = (phase: ManagedServerPhase): ManagedServerStatus => ({
  model: {
    id: "sweep-next-edit-1.5b",
    name: "Sweep Next-Edit 1.5B",
    sizeBytes: 1_500_000_000,
    serverBytes: 20_000_000,
    memoryBytes: 2_600_000_000,
  },
  modelsDir: "/Users/test/.polaris/models",
  freeBytes: 50_000_000_000,
  endpoint: null,
  phase,
  memoryBytes: null,
  loadMs: null,
});

const DOWNLOADING = status(
  ManagedServerPhase.cases.Downloading.make({
    file: "model",
    receivedBytes: 500_000_000,
    totalBytes: 1_500_000_000,
  })
);

const ABSENT = status(ManagedServerPhase.cases.Absent.make({}));

const SERVING = status(ManagedServerPhase.cases.Serving.make({}));

let fake: FakeBridge;

const showing = (value: ManagedServerStatus) =>
  predictionStore.setState((state) => ({ managed: { ...state.managed, [KEY]: value } }));

beforeEach(() => {
  fake = installFakeBridge();
  fake.answer("prediction.settings.set", (input) => ({
    ok: true,
    value: predictionPreferenceView(input.preferences),
  }));
  predictionStore.setState({ preferences: { local: DEFAULT_PREDICTION_PREFERENCES }, managed: {} });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetModelWell();
  predictionStore.setState({ preferences: {}, managed: {}, inspections: {} });
});

const well = (connected = true) =>
  render(<ManagedModel hostKey="local" side="client" machine="This Mac" connected={connected} />);

const page = () => within(document.body);

test("offline, a kept phase draws no progress and offers no Cancel", () => {
  showing(DOWNLOADING);
  well(false);

  expect(page().getByRole("status").textContent).toBe("This Mac is offline");
  expect(page().queryByRole("progressbar")).toBeNull();
  expect(page().queryByRole("button", { name: "Cancel" })).toBeNull();
});

test("an action's failure goes once the server has moved on from the phase it failed in", async () => {
  showing(ABSENT);
  fake.refuse("prediction.managed", { code: "Unavailable", message: "no space left" });
  well();

  await act(async () =>
    fireEvent.click(page().getByRole("button", { name: "Download Sweep Next-Edit 1.5B" }))
  );
  expect(page().getByRole("alert").textContent).toContain("no space left");
  await act(async () => showing(SERVING));
  expect(page().queryByRole("alert")).toBeNull();
});

test("a folder save in flight leaves a running download's Cancel enabled", async () => {
  const pending = Promise.withResolvers<Result<PredictionPreferences>>();

  showing(DOWNLOADING);
  fake.answer("prediction.settings.set", () => pending.promise);
  well();
  const folder = page().getByPlaceholderText("~/.polaris/models");

  fireEvent.change(folder, { target: { value: "/Volumes/Models" } });
  await act(async () => fireEvent.blur(folder));
  expect(page().getByRole("button", { name: "Cancel" }).hasAttribute("disabled")).toBe(false);
  await act(async () =>
    pending.resolve({ ok: true, value: { ...DEFAULT_PREDICTION_PREFERENCES, modelsDir: null } })
  );
});

test("a folder whose save failed stays in the field when the stored one changes", async () => {
  showing(SERVING);
  fake.refuse("prediction.settings.set", { code: "Unavailable", message: "folder unwritable" });
  well();
  const folder = page().getByPlaceholderText("~/.polaris/models");

  fireEvent.change(folder, { target: { value: "/Volumes/Models" } });
  await act(async () => fireEvent.blur(folder));
  await act(async () =>
    predictionStore.setState({
      preferences: { local: { ...DEFAULT_PREDICTION_PREFERENCES, modelsDir: "/elsewhere" } },
    })
  );
  expect(folder).toHaveProperty("value", "/Volumes/Models");
});

test("the model and folder can't be changed before this machine's preferences arrive", () => {
  predictionStore.setState({ preferences: {} });
  showing(SERVING);
  well();

  expect(page().getByPlaceholderText("~/.polaris/models").hasAttribute("disabled")).toBe(true);
});
