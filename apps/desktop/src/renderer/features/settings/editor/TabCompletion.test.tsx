import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { HostView, Result } from "../../../../shared/api.ts";
import {
  DEFAULT_PREDICTION_PREFERENCES,
  type PredictionClientEndpoints,
  predictionPreferenceView,
} from "../../../../shared/predictionPlacement.ts";
import { installFakeBridge, type FakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { HOSTS } from "../../needs-you/preview/fixtures.ts";
import { predictionStore } from "../../editor/prediction/store.ts";
import { resetEndpointWrites } from "./endpoints.ts";
import { TabCompletion } from "./TabCompletion.tsx";

const host = (key: string, kind: HostView["kind"]): HostView => {
  const base = HOSTS[0];

  if (base === undefined) throw new Error("needs-you fixtures have no Host");

  return { ...base, key, kind, label: key, alias: kind === "local" ? null : key };
};

const hosts = [host("local", "local"), host("studio", "ssh")];

const ENDPOINT = { kind: "openai", url: "http://127.0.0.1:8080" } as const;

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
  fake.answerOk("prediction.enabled.get", { enabled: true, configured: true });
  fake.answerOk("prediction.clientEndpoints.get", [ENDPOINT]);
  fake.answer("prediction.settings.set", (input) => ({
    ok: true,
    value: predictionPreferenceView(input.preferences),
  }));
  fake.answerOk("prediction.enabled.set", { enabled: true, configured: true });
  fake.refuse("prediction.inspect", { code: "Unavailable", message: "no inspection here" });
  predictionStore.setState({
    loaded: true,
    enabled: true,
    clientEndpoints: [ENDPOINT],
    preferences: { local: DEFAULT_PREDICTION_PREFERENCES, studio: DEFAULT_PREDICTION_PREFERENCES },
  });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetEndpointWrites();
  predictionStore.setState({
    preferences: {},
    inspections: {},
    clientEndpoints: [],
    loaded: false,
  });
});

const page = () => within(document.body);

test("a behaviour row saved never clears a Host's failed inspection", async () => {
  fake.refuse("prediction.inspect", { code: "Unavailable", message: "studio didn't answer" });
  render(<TabCompletion hosts={hosts} />);

  await page().findByText(/studio didn't answer/);
  await act(async () => fireEvent.click(page().getByRole("radio", { name: "Subtle" })));
  await waitFor(() => expect(fake.sent("prediction.settings.set").length).toBeGreaterThan(0));
  expect(page().getByText(/studio didn't answer/)).toBeTruthy();
});

test("Remove while an Add is saving writes nothing over it", async () => {
  const pending = Promise.withResolvers<Result<PredictionClientEndpoints>>();

  fake.answer("prediction.clientEndpoints.set", () => pending.promise);
  render(<TabCompletion hosts={hosts} />);
  const form = within(await page().findByLabelText("Use my own model server"));

  fireEvent.change(form.getByPlaceholderText("http://127.0.0.1:8080"), {
    target: { value: "http://127.0.0.1:9090" },
  });
  await act(async () => fireEvent.click(form.getByRole("button", { name: "Add endpoint" })));
  await act(async () =>
    fireEvent.click(form.getByRole("button", { name: /Remove http:\/\/127\.0\.0\.1:8080/ }))
  );
  expect(fake.sent("prediction.clientEndpoints.set")).toHaveLength(1);
  await act(async () =>
    pending.resolve({
      ok: true,
      value: [ENDPOINT, { kind: "openai", url: "http://127.0.0.1:9090" }],
    })
  );
});

test("a machine that left the list puts the model well back on this machine", async () => {
  const view = render(<TabCompletion hosts={hosts} />);

  await act(async () => {
    fireEvent.keyDown(page().getByRole("combobox", { name: "Model server machine" }), {
      key: "ArrowDown",
    });
  });
  await act(async () => {
    fireEvent.keyDown(page().getByRole("option", { name: "studio" }), { key: "Enter" });
  });
  expect(page().getByText("Model · studio")).toBeTruthy();
  view.rerender(<TabCompletion hosts={[host("local", "local")]} />);
  expect(page().queryByText("Model · studio")).toBeNull();
  expect(page().getByText("Model · local")).toBeTruthy();
});

test("a Host's placement can't be changed before its preferences arrive", async () => {
  predictionStore.setState({ preferences: { local: DEFAULT_PREDICTION_PREFERENCES } });
  render(<TabCompletion hosts={hosts} />);

  expect(
    page()
      .getByRole("combobox", { name: "Completion placement for studio" })
      .hasAttribute("disabled")
  ).toBe(true);
  expect(
    page()
      .getByRole("combobox", { name: "Completion placement for local" })
      .hasAttribute("disabled")
  ).toBe(false);
});
