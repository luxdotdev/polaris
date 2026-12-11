import "../../test/dom.testing.ts";
import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Toaster } from "@polaris/ui";
import type { AppEvent, PolarisApi, RequestInput } from "../../../shared/api.ts";
import { SessionId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { hostModel, hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { connectClientSettingNotices, reportClientSettingsActivity } from "./clientSettings.ts";

globalThis.requestAnimationFrame ??= () => 0;

afterEach(cleanup);

test("an agent change shows Undo and its action sends the exact request id", async () => {
  let send: (event: AppEvent) => void = () => {};

  const requests: Array<RequestInput<"clientSettings.undo">> = [];

  const api: PolarisApi = {
    request: (method, input) => {
      if (method === "clientSettings.undo") {
        // SAFETY: this fixture receives only the undo request fired by the toast below.
        requests.push(input as RequestInput<"clientSettings.undo">);
      }

      // SAFETY: clientSettings.undo returns null and is the only request in this fixture.
      return Promise.resolve({ ok: true, value: null }) as never;
    },
    subscribe: () => () => {},
    onAppEvent: (listener) => {
      send = listener;

      return () => {};
    },
  };

  const disconnect = connectClientSettingNotices(api);
  const view = render(<Toaster />);

  try {
    send({
      kind: "client-settings-changed",
      requestId: "theme-change",
      key: "theme",
      value: "light",
      previousValue: "dark",
    });
    const undo = await view.findByRole("button", { name: "Undo" });
    expect(view.getByText("Changed theme").textContent).toBe("Changed theme");
    fireEvent.click(undo);
    await waitFor(() => expect(requests).toEqual([{ requestId: "theme-change" }]));
  } finally {
    disconnect();
  }
});

test("a session chosen before its Workspace is known is reported once it arrives (LA-H4)", async () => {
  const sent: Array<RequestInput<"clientSettings.activity">> = [];

  const api: PolarisApi = {
    request: (method, input) => {
      if (method === "clientSettings.activity") {
        // SAFETY: the method was just checked, so the input is an activity request.
        sent.push(input as RequestInput<"clientSettings.activity">);
      }

      // SAFETY: clientSettings.activity answers null.
      return Promise.resolve({ ok: true, value: null }) as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  const app = createStore<AppState>(() => ({ ...initialState, hosts: [hostView("local")] }));
  const navigation = createNavigation({ app, storage: null });

  navigation.actions.selectHost("local");
  navigation.actions.selectSession({ hostKey: "local", sessionId: SessionId.make("s") });
  const stop = reportClientSettingsActivity(api, navigation, app);

  try {
    expect(sent.at(-1)?.sessionId).toBeNull();
    app.setState({
      hostModels: { local: hostModel([{ id: "w", sessions: [{ id: "s", state: "idle" }] }]) },
    });
    await waitFor(() => expect(sent.at(-1)?.sessionId).toBe(SessionId.make("s")));
    expect(navigation.store.getState().workspaceId).toBeNull();
  } finally {
    stop();
  }
});
