/** The two agent hand-offs in Requests (08-3): asked once, kept across remounts, never repeated. */
import "../../../../test/dom.testing.ts";
import "../../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { RequestOutput, Result } from "../../../../../shared/api.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import type { AppState, Connection } from "../../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { fixtureAppState, HOST } from "../../../traces/preview/appState.ts";
import { FIXTURE_SESSION } from "../../../traces/preview/fixtures.ts";
import { placementOf } from "../../../traces/model/agentSetup.ts";
import { SetUpWithAgent } from "../../../traces/ui/setup/SetUpWithAgent.tsx";
import { resetHandoffs } from "./handoff.ts";
import { EmptyCheckout } from "./EmptyCheckout.tsx";
import { NoSpans } from "./NoSpans.tsx";

const AT = { hostKey: HOST, sessionId: FIXTURE_SESSION };

const SLOT = { at: AT, hostKey: HOST, workspaceId: "w-ledger" };

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  resetHandoffs();
  standInBridge(null);
});

const mount = (children: ReactNode) => {
  const store = createStore<AppState>(() => fixtureAppState());

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  return render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );
};

type Dispatched = Result<RequestOutput<"dispatch">>;

type Installed = Result<RequestOutput<"traces.installSkill">>;

/** Holds every answer to `method` until the test gives it. */
const hold = <A,>(register: (push: (resolve: (a: A) => void) => void) => void) => {
  const waiting: Array<(a: A) => void> = [];

  register((resolve) => void waiting.push(resolve));

  return async (a: A) => {
    await act(async () => {
      waiting.shift()?.(a);
      await Promise.resolve();
    });
  };
};

const SENT: Dispatched = { ok: true, value: { sequence: null } };

const REFUSED: Dispatched = { ok: false, error: { code: "Unknown", message: "Busy" } };

const holdDispatch = () =>
  hold<Dispatched>((push) =>
    bridge.answer("dispatch", () => new Promise<Dispatched>((resolve) => push(resolve)))
  );

const askButton = () => screen.getByTestId<HTMLButtonElement>("requests-ask-agent");

const status = () => screen.queryByRole("status")?.textContent ?? "";

const emptyCheckout = () => (
  <EmptyCheckout {...SLOT} onNew={() => undefined} onPasteCurl={() => undefined} />
);

test("once the agent session has the request, asking isn't offered again", async () => {
  mount(emptyCheckout());

  const answer = holdDispatch();

  fireEvent.click(askButton());
  await answer(SENT);
  await waitFor(() => expect(status()).toContain("Asked this agent session"));

  fireEvent.click(askButton());
  expect(bridge.sent("dispatch")).toHaveLength(1);
  expect(askButton().disabled).toBe(true);
});

test("a refused ask says so, and a new ask drops that line while it is out", async () => {
  mount(emptyCheckout());

  const answer = holdDispatch();

  fireEvent.click(askButton());
  await answer(REFUSED);
  await waitFor(() => expect(status()).toContain("didn’t take the request"));

  fireEvent.click(askButton());
  await waitFor(() => expect(bridge.sent("dispatch")).toHaveLength(2));
  expect(status()).not.toContain("didn’t");
});

const holdInstall = () =>
  hold<Installed>((push) =>
    bridge.answer("traces.installSkill", () => new Promise<Installed>((resolve) => push(resolve)))
  );

const tracingButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Ask an agent to add tracing" });

const INSTALLED: Installed = { ok: true, value: { paths: [] } };

test("once an agent session is adding tracing, the hand-off isn't offered again", async () => {
  mount(<NoSpans {...SLOT} />);
  bridge.answerOk("dispatch", { sequence: null });

  const install = holdInstall();

  fireEvent.click(tracingButton());
  await install(INSTALLED);
  await waitFor(() => expect(status()).toContain("An agent session is adding tracing"));

  fireEvent.click(tracingButton());
  expect(bridge.sent("traces.installSkill")).toHaveLength(1);
  expect(tracingButton().disabled).toBe(true);
});

test("a new Send remounting the no-spans card keeps the hand-off and its session link", async () => {
  const first = mount(<NoSpans {...SLOT} />);

  bridge.answerOk("dispatch", { sequence: null });

  const install = holdInstall();

  fireEvent.click(tracingButton());
  await install(INSTALLED);
  await waitFor(() => expect(status()).toContain("An agent session is adding tracing"));

  // SendPane keys the answer by the latest Send, so a new Send mounts a fresh card.
  first.unmount();
  mount(<NoSpans {...SLOT} />);

  expect(status()).toContain("An agent session is adding tracing");
  expect(screen.getByRole("button", { name: "Open agent session" })).toBeTruthy();
  expect(tracingButton().disabled).toBe(true);
});

test("a setup finishing while the card is gone is reported when it shows again", async () => {
  const first = mount(<NoSpans {...SLOT} />);

  bridge.answerOk("dispatch", { sequence: null });

  const install = holdInstall();

  fireEvent.click(tracingButton());
  first.unmount();
  await install(INSTALLED);

  mount(<NoSpans {...SLOT} />);
  await waitFor(() => expect(status()).toContain("An agent session is adding tracing"));
  expect(screen.getByRole("button", { name: "Open agent session" })).toBeTruthy();
});

const fixturePlace = () => {
  const model = fixtureAppState().hostModels[HOST];
  const session = model?.sessions.get(FIXTURE_SESSION)?.session;

  if (model === undefined || session === undefined) throw new Error("no fixture session");

  return { session, placement: placementOf(session, model.reviewCheckouts.values()) };
};

test("a setup started here shows in Traces' setup card, which offers no second one", async () => {
  const { session, placement } = fixturePlace();

  mount(
    <>
      <NoSpans {...SLOT} />
      <SetUpWithAgent
        hostKey={HOST}
        workspaceId={SLOT.workspaceId}
        session={session}
        placement={placement}
        onInstrument={null}
      />
    </>
  );
  bridge.answerOk("dispatch", { sequence: null });

  const install = holdInstall();
  const traces = () => screen.getByRole<HTMLButtonElement>("button", { name: "Set up tracing" });

  fireEvent.click(tracingButton());
  expect(screen.getByTestId("traces-setup-progress").textContent).toContain("Installing");
  expect(traces().disabled).toBe(true);

  await install(INSTALLED);
  await waitFor(() =>
    expect(screen.getByTestId("traces-setup-progress").textContent).toContain(
      "An agent session is setting up tracing"
    )
  );

  fireEvent.click(traces());
  expect(traces().disabled).toBe(true);
  expect(bridge.sent("traces.installSkill")).toHaveLength(1);
});

test("an install that rejects ends the setup with its message, and it can run again", async () => {
  mount(<NoSpans {...SLOT} />);
  bridge.answer("traces.installSkill", () => Promise.reject(new Error("Bridge closed")));

  fireEvent.click(tracingButton());
  await waitFor(() => expect(status()).toContain("Bridge closed"));
  expect(tracingButton().disabled).toBe(false);
});

test("an install the Host refuses shows its fix under the message", async () => {
  mount(<NoSpans {...SLOT} />);
  bridge.answer("traces.installSkill", async () => ({
    ok: false,
    error: { code: "Unknown", message: "No skill for this Harness", fix: "Update the Daemon" },
  }));

  fireEvent.click(tracingButton());
  await waitFor(() => expect(status()).toContain("No skill for this Harness"));
  expect(screen.getByTestId("requests-setup-fix").textContent).toBe("Update the Daemon");
});
