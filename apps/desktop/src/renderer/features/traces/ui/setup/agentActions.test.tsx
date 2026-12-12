import "../../../../test/dom.testing.ts";
import { type Capability, SessionId, type SessionState } from "@polaris/protocol";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { useSyncExternalStore } from "react";
import { createStore } from "zustand/vanilla";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import type { HostModel } from "../../../../store/hostModel.ts";
import { standInBridge } from "../../../bridge.ts";
import type { SetupState } from "../../model/setup.ts";
import { mountApp } from "../../settings/app.testing.tsx";
import { FRESH_SETTINGS, SIGHTLINE_SETTINGS } from "../../settings/fixtures.ts";
import { tracesSettingsTarget } from "../../settings/focus.ts";
import { clearSetupAgents } from "./agentActions.ts";
import { TracesSetup } from "./TracesSetup.tsx";
import { dismissedFixedCards, useSetupPlace } from "./useSetupPlace.ts";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
  tracesSettingsTarget.setState(null, true);
  dismissedFixedCards.setState(new Set(), true);
  clearSetupAgents();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  // The stores outlive this file in the one-process run; the next file starts from empty.
  tracesSettingsTarget.setState(null, true);
  dismissedFixedCards.setState(new Set(), true);
  clearSetupAgents();
});

const S1 = SessionId.make("s1");

const S2 = SessionId.make("s2");

const EMPTY: SetupState = { kind: "empty", endpoint: "http://127.0.0.1:4319/otlp/abc" };

const WITH_SETTINGS: ReadonlyArray<Capability> = ["traces", "traces.settings"];

/** The session Traces shows; a test moves it to another under the mounted card. */
const shown = createStore<SessionId>(() => S1);

const Setup = () => {
  const sessionId = useSyncExternalStore(shown.subscribe, shown.getState);

  return (
    <TracesSetup state={EMPTY} place={useSetupPlace({ hostKey: "mac", sessionId }, "sightline")} />
  );
};

/** s1 in `state`, plus an idle s2 in the same Workspace. */
const withSessions =
  (state: SessionState) =>
  (model: HostModel): HostModel => {
    const sessions = new Map(model.sessions);
    const s1 = sessions.get(S1);

    if (s1 !== undefined) {
      sessions.set(S1, { ...s1, session: { ...s1.session, state } });
      sessions.set(S2, { ...s1, session: { ...s1.session, id: S2, state: "idle" } });
    }

    return { ...model, sessions };
  };

const mount = (state: SessionState = "idle") => {
  shown.setState(S1, true);

  return mountApp(<Setup />, { capabilities: WITH_SETTINGS, edit: withSessions(state) });
};

const ask = () => screen.getByRole("button", { name: "Ask an agent to make this change" });

const click = async (button: HTMLElement) => {
  fireEvent.click(button);
  await act(async () => undefined);
};

/** Holds every `dispatch` until the test releases it. */
const holdDispatch = () => {
  const held: Array<() => void> = [];

  fake.answer(
    "dispatch",
    () =>
      new Promise((resolve) => held.push(() => resolve({ ok: true, value: { sequence: null } })))
  );

  return held;
};

test("a second ask clears the first one's line while it is in flight (15-5)", async () => {
  fake.answerOk("traces.settings", SIGHTLINE_SETTINGS);
  await mount();
  await click(ask());
  expect(screen.getByTestId("traces-fixed-asked").textContent).toContain("as its next turn");

  holdDispatch();
  await click(ask());

  expect(screen.queryByTestId("traces-fixed-asked")?.textContent ?? null).toBeNull();
  expect(ask().hasAttribute("disabled")).toBe(true);
});

test("'still starting' goes once the agent session has started", async () => {
  fake.answerOk("traces.settings", SIGHTLINE_SETTINGS);
  const { store } = await mount("starting");

  await click(ask());
  expect(screen.getByTestId("traces-fixed-asked").textContent).toContain("still starting");

  act(() =>
    store.setState((s) => ({
      hostModels: { mac: withSessions("idle")(s.hostModels.mac!) },
    }))
  );

  expect(screen.queryByTestId("traces-fixed-asked")?.textContent ?? null).toBeNull();
});

test("what was asked stays with its agent session when Traces shows another", async () => {
  fake.answerOk("traces.settings", SIGHTLINE_SETTINGS);
  await mount();
  await click(ask());
  expect(screen.getByTestId("traces-fixed-asked")).toBeTruthy();

  act(() => shown.setState(S2, true));

  expect(screen.queryByTestId("traces-fixed-asked")?.textContent ?? null).toBeNull();
});

test("an ask whose dispatch throws frees the button and says it failed", async () => {
  fake.answerOk("traces.settings", SIGHTLINE_SETTINGS);
  fake.answer("dispatch", () => Promise.reject(new Error("bridge gone")));
  await mount();
  await click(ask());

  expect(ask().hasAttribute("disabled")).toBe(false);
  expect(screen.getByTestId("traces-fixed-asked").textContent).toContain("bridge gone");
});

test("while Set up tracing runs, asking is disabled, and the other way round", async () => {
  fake.answerOk("traces.settings", SIGHTLINE_SETTINGS);
  fake.answer("traces.installSkill", () => new Promise(() => undefined));
  await mount();
  await click(screen.getByRole("button", { name: "Set up tracing" }));

  expect(ask().hasAttribute("disabled")).toBe(true);

  cleanup();
  clearSetupAgents();
  holdDispatch();
  await mount("working");
  await click(ask());

  expect(screen.getByRole("button", { name: "Set up tracing" }).hasAttribute("disabled")).toBe(
    true
  );
});

test("while detection reads, neither the card nor the generic fixed-exporter section shows", async () => {
  fake.answer("traces.settings", () => new Promise(() => undefined));
  await mount();

  expect(screen.queryByText("An exporter with its URL fixed in code")).toBeNull();
  expect(screen.queryByTestId("traces-fixed-exporter")).toBeNull();

  cleanup();
  fake.answerOk("traces.settings", FRESH_SETTINGS);
  await mount();

  expect(screen.getByText("An exporter with its URL fixed in code")).toBeTruthy();
});
