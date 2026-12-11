/** "Start a sweep" (15-9): one start per Workspace at a time, its outcome kept, never repeated. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { fixtureVulnerabilitiesApi } from "../preview/fixtureApi.ts";
import type { RequestOutput, Result } from "../../../../shared/api.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { resetSweepStarts } from "../model/sweepStart.ts";
import { UNKNOWN_ACCESS } from "../../harness/model/security.ts";
import { AT, installVulnerabilitiesLayout, mount } from "./mount.testing.tsx";

installVulnerabilitiesLayout();

afterEach(() => resetSweepStarts());

type Answer = Result<RequestOutput<"dispatch">>;

/** A fresh fake bridge that still answers the Harness picker's Models, as `mount`'s does. */
const bridgeWithModels = () => {
  const bridge = installFakeBridge();

  bridge.answer("harness.models", ({ harness }) => ({
    ok: true,
    value: {
      harness,
      models: [],
      switchesModel: true,
      backgroundsCommands: false,
      runsShellCommands: false,
      steersAttachments: false,
      stopsSubagents: false,
      access: UNKNOWN_ACCESS,
      fetchedAt: "2026-12-04T00:00:00.000Z",
    },
  }));

  return bridge;
};

/** Holds each `dispatch` until the test answers it; counts them. */
const holdDispatches = (bridge: ReturnType<typeof installFakeBridge>) => {
  const waiting: Array<(answer: Answer) => void> = [];

  bridge.answer("dispatch", () => new Promise<Answer>((resolve) => waiting.push(resolve)));

  return {
    count: () => bridge.sent("dispatch").length,
    answer: async (answer: Answer) => {
      await act(async () => {
        waiting.shift()?.(answer);
        await Promise.resolve();
      });
    },
  };
};

const OK: Answer = { ok: true, value: { sequence: null } };

const REFUSED: Answer = { ok: false, error: { code: "Unknown", message: "No" } };

/** Mounts with sessions in the Workspace, so the form has a runner, and opens the header's form. */
const openForm = async () => {
  mount(fixtureVulnerabilitiesApi());

  const dispatches = holdDispatches(bridgeWithModels());

  fireEvent.click(await screen.findByTestId("vulnerabilities-start-sweep"));

  return dispatches;
};

const primary = () => screen.getByTestId<HTMLButtonElement>("start-sweep-button");

const status = () => screen.queryByRole("status")?.textContent ?? null;

const togglePopover = async () => {
  fireEvent.click(screen.getByTestId("vulnerabilities-start-sweep"));
  await waitFor(() => expect(screen.queryByTestId("start-sweep")).toBeNull());
  fireEvent.click(screen.getByTestId("vulnerabilities-start-sweep"));
  await screen.findByTestId("start-sweep");
};

test("a start in flight survives closing the popover, and its outcome shows when it opens again", async () => {
  const dispatches = await openForm();

  fireEvent.click(
    await screen.findByText("Start a sweep", { selector: "[data-testid=start-sweep-button]" })
  );
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await togglePopover();

  expect(primary().disabled).toBe(true);
  fireEvent.click(primary());
  expect(dispatches.count()).toBe(1);

  await dispatches.answer(OK);
  await waitFor(() => expect(status()).toContain("A new agent session is sweeping"));
});

test("a started sweep doesn't offer the same start again", async () => {
  const dispatches = await openForm();

  fireEvent.click(await screen.findByTestId("start-sweep-button"));
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await dispatches.answer(OK);
  await waitFor(() => expect(status()).toContain("A new agent session is sweeping"));

  fireEvent.click(primary());
  expect(dispatches.count()).toBe(1);
  expect(primary().disabled).toBe(true);
});

test("trying again after a failure drops the failure line while the new start is out", async () => {
  const dispatches = await openForm();

  fireEvent.click(await screen.findByTestId("start-sweep-button"));
  await waitFor(() => expect(dispatches.count()).toBe(1));
  await dispatches.answer(REFUSED);
  await waitFor(() => expect(status()).toContain("didn’t start"));

  fireEvent.click(primary());
  await waitFor(() => expect(dispatches.count()).toBe(2));
  expect(status() ?? "").not.toContain("didn’t start");
});

/** A Host key no other test reports Harnesses for: their availability is app-wide. */
const CHECKING = "sweep-checking-host";

test("while the Host's Harnesses are still being checked, the form never offers New session", async () => {
  const { store, navigation } = mount(fixtureVulnerabilitiesApi(), null, (s) => ({
    ...s,
    hosts: s.hosts.map((h) => (h.key === AT.hostKey ? { ...h, key: CHECKING } : h)),
    hostModels: Object.fromEntries(
      Object.entries(s.hostModels).map(([k, m]): [string, typeof m] =>
        k === AT.hostKey ? [CHECKING, { ...m, sessions: new Map() }] : [k, m]
      )
    ),
  }));

  // The Host's Harnesses are asked of this bridge, which never answers.
  bridgeWithModels().answer("harness.availability", () => new Promise(() => undefined));
  act(() => navigation.actions.selectWorkspace({ ...AT, hostKey: CHECKING }));
  expect(store.getState().hosts.some((h) => h.key === CHECKING)).toBe(true);
  fireEvent.click(await screen.findByTestId("vulnerabilities-start-sweep"));

  await waitFor(() =>
    expect(screen.getByTestId("model-picker").textContent).toBe("Checking harnesses…")
  );
  expect(primary().textContent).not.toBe("New session");
  expect(primary().disabled).toBe(true);
});
