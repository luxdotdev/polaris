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
import {
  managedKey,
  predictionStore,
  resetPredictionStore,
} from "../../editor/prediction/store.ts";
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
  resetPredictionStore();
  resetModelWell();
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
  resetPredictionStore();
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
  expect(page().getByRole("combobox", { name: "Model on this Mac" }).hasAttribute("disabled")).toBe(
    true
  );
  expect(page().getByRole("button", { name: "Choose…" }).hasAttribute("disabled")).toBe(true);
});

test("offline, a kept Serving status draws no meter, no Remove and no stale folder caption", () => {
  showing({ ...SERVING, memoryBytes: 2_000_000_000 });
  render(
    <ManagedModel
      hostKey="local"
      side="client"
      machine="This Mac"
      connected={false}
      ramBytes={16_000_000_000}
    />
  );

  expect(page().getByRole("status").textContent).toBe("This Mac is offline");
  expect(page().queryByRole("meter")).toBeNull();
  expect(page().queryByRole("button", { name: "Remove downloaded model" })).toBeNull();
  expect(page().queryByText(/Users\/test\/\.polaris\/models/)).toBeNull();
  expect(page().getByPlaceholderText("~/.polaris/models").hasAttribute("disabled")).toBe(true);
});

test("live, Serving shows the folder it runs from and its memory", () => {
  showing({ ...SERVING, memoryBytes: 2_000_000_000 });
  render(
    <ManagedModel
      hostKey="local"
      side="client"
      machine="This Mac"
      connected
      ramBytes={16_000_000_000}
    />
  );

  expect(page().getByText(/^\/Users\/test\/\.polaris\/models · \d+ GB free$/)).toBeTruthy();
  expect(page().getByRole("meter")).toBeTruthy();
});

test("while the folder picker is open, the folder, the model and Choose… can't be used", async () => {
  const picked = Promise.withResolvers<Result<string | null>>();

  showing(SERVING);
  fake.answer("prediction.modelsDir.choose", () => picked.promise);
  well();
  await act(async () => fireEvent.click(page().getByRole("button", { name: "Choose…" })));

  expect(page().getByRole("button", { name: "Choose…" }).hasAttribute("disabled")).toBe(true);
  expect(page().getByPlaceholderText("~/.polaris/models").hasAttribute("disabled")).toBe(true);
  expect(page().getByRole("combobox", { name: "Model on this Mac" }).hasAttribute("disabled")).toBe(
    true
  );
  await act(async () => picked.resolve({ ok: true, value: "/Volumes/Models" }));

  expect(fake.sent("prediction.settings.set").at(-1)?.preferences.modelsDir).toBe(
    "/Volumes/Models"
  );
  expect(page().getByRole("button", { name: "Choose…" }).hasAttribute("disabled")).toBe(false);
});

test("a picker that fails or throws says so in the well", async () => {
  showing(SERVING);
  fake.refuse("prediction.modelsDir.choose", { code: "Unavailable", message: "no dialog" });
  well();
  await act(async () => fireEvent.click(page().getByRole("button", { name: "Choose…" })));

  expect(page().getByRole("alert").textContent).toContain("no dialog");
  fake.answer("prediction.modelsDir.choose", () => Promise.reject(new Error("window closed")));
  await act(async () => fireEvent.click(page().getByRole("button", { name: "Choose…" })));

  expect(page().getByRole("alert").textContent).toContain("window closed");
  expect(fake.sent("prediction.settings.set")).toHaveLength(0);
});

test("a settings failure after an action's failure is the one shown", async () => {
  showing(ABSENT);
  fake.refuse("prediction.managed", { code: "Unavailable", message: "no space left" });
  fake.refuse("prediction.settings.set", { code: "Unavailable", message: "folder unwritable" });
  well();
  await act(async () =>
    fireEvent.click(page().getByRole("button", { name: "Download Sweep Next-Edit 1.5B" }))
  );
  const folder = page().getByPlaceholderText("~/.polaris/models");

  fireEvent.change(folder, { target: { value: "/Volumes/Models" } });
  await act(async () => fireEvent.blur(folder));

  expect(
    page()
      .getAllByRole("alert")
      .map((a) => a.textContent)
  ).toEqual(["folder unwritable"]);
});

test("an action that fails after the server moved on speaks for the phase it is in now", async () => {
  const reply = Promise.withResolvers<Result<ManagedServerStatus>>();

  showing(DOWNLOADING);
  fake.answer("prediction.managed", () => reply.promise);
  well();
  await act(async () => fireEvent.click(page().getByRole("button", { name: "Cancel" })));
  await act(async () => showing(SERVING));
  await act(async () =>
    reply.resolve({ ok: false, error: { code: "Unavailable", message: "cancel refused" } })
  );

  expect(page().getByRole("alert").textContent).toContain("cancel refused");
});

test("a failure doesn't come back when the server returns to the phase it failed in", async () => {
  showing(ABSENT);
  fake.refuse("prediction.managed", { code: "Unavailable", message: "no space left" });
  well();
  await act(async () =>
    fireEvent.click(page().getByRole("button", { name: "Download Sweep Next-Edit 1.5B" }))
  );
  await act(async () => showing(SERVING));
  await act(async () => showing(ABSENT));

  expect(page().queryByRole("alert")).toBeNull();
});

test("typing the stored folder back clears the failure about the folder typed over it", async () => {
  showing(SERVING);
  fake.refuse("prediction.settings.set", { code: "Unavailable", message: "folder unwritable" });
  well();
  const folder = page().getByPlaceholderText("~/.polaris/models");

  fireEvent.change(folder, { target: { value: "/Volumes/Models" } });
  await act(async () => fireEvent.blur(folder));
  expect(page().getByRole("alert").textContent).toContain("folder unwritable");
  fireEvent.change(folder, { target: { value: "" } });
  await act(async () => fireEvent.blur(folder));

  expect(page().queryByRole("alert")).toBeNull();
});

test("while an action is out, every action button waits", async () => {
  const reply = Promise.withResolvers<Result<ManagedServerStatus>>();

  showing(
    status(ManagedServerPhase.cases.Failed.make({ reason: "server-failed", message: "", log: [] }))
  );
  fake.answer("prediction.managed", () => reply.promise);
  well();
  await act(async () => fireEvent.click(page().getByRole("button", { name: "Try again" })));

  for (const name of ["Try again", "Remove downloaded model"])
    expect(page().getByRole("button", { name }).hasAttribute("disabled")).toBe(true);
  await act(async () => reply.resolve({ ok: true, value: SERVING }));
});
