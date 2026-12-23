import { ACTION_STATES } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import type { ProfilesApi } from "../../data/profilesApi.ts";
import { selectTrace } from "../../model/store.ts";
import { BIG_TRACE, ERROR_TRACE } from "../../preview/fixtures.ts";
import { fixtureProfilesApi } from "../../preview/profiles.ts";
import {
  AT,
  hostIn,
  LEDGER_PID,
  mountProfiles,
  openProfilesTab,
  resetProfilesTest,
} from "../profile/profiles.testing.tsx";
import { profileActionsViewOf } from "./attach.ts";

afterEach(resetProfilesTest);

const restartButton = async () => {
  await screen.findByTestId("waterfall");
  await openProfilesTab();

  return screen.findByTestId("profiles-restart");
};

test("a refusal for one service doesn't stay under another service's button", async () => {
  mountProfiles({ profiles: fixtureProfilesApi({ owned: [] }) });
  fireEvent.click(await restartButton());
  await screen.findByRole("alert");

  // Open the failing test's trace: the button now restarts ledger-tests.
  act(() => selectTrace(AT, ERROR_TRACE.id));
  await waitFor(() =>
    expect(screen.getByTestId("profiles-restart").textContent).toContain("ledger-tests")
  );

  expect(screen.queryByTestId("profiles-refused")).toBeNull();
});

test("a restart still in flight keeps its button disabled across the tab switch", async () => {
  const base = fixtureProfilesApi({ owned: [LEDGER_PID] });
  const stalled: ProfilesApi = { ...base, restart: () => new Promise(() => undefined) };

  mountProfiles({ profiles: stalled });
  fireEvent.click(await restartButton());
  expect(screen.getByTestId("profiles-restart").hasAttribute("disabled")).toBe(true);

  fireEvent.click(screen.getByRole("radio", { name: /Traces/ }));
  await openProfilesTab();

  expect(screen.getByTestId("profiles-restart").hasAttribute("disabled")).toBe(true);
  expect(screen.getByTestId("profiles-restart").textContent).toContain("Restarting ledger-api…");
});

test("Restart with profiling names the process it stops and waits for the Host to be connected", async () => {
  const { store } = mountProfiles();
  const button = await restartButton();

  expect(button.hasAttribute("disabled")).toBe(false);
  expect(screen.getByTestId("profiles-restart-consequence").textContent).toBe(
    `Stops pid ${LEDGER_PID} and starts it again with profiling`
  );

  act(() => store.setState({ hosts: [hostIn("reconnecting", 1)] }));

  expect(screen.getByTestId("profiles-restart").hasAttribute("disabled")).toBe(true);
});

const noProfiles = (): ProfilesApi => ({
  ...fixtureProfilesApi(),
  watch: (_at, on) => {
    on.next({ profiles: [] });

    return () => undefined;
  },
});

test("without a trace to restart, the sidebar explains why only until a recording is listed", async () => {
  mountProfiles({ scene: "empty", profiles: noProfiles() });
  await openProfilesTab();

  expect((await screen.findByTestId("profiles-no-target")).textContent).toBe(
    "No profiles yet. Restart with profiling needs a trace from the running service"
  );

  cleanup();
  mountProfiles({ scene: "empty" });
  await openProfilesTab();
  await screen.findAllByTestId("profiles-row");

  expect(screen.queryByTestId("profiles-no-target")).toBeNull();
});

test("Profile for 5 s stays disabled across a tab switch and keeps its refusal (15-2)", async () => {
  let answer: (value: Awaited<ReturnType<NonNullable<ProfilesApi["attach"]>>>) => void = () => {};

  const base = fixtureProfilesApi({ owned: [LEDGER_PID] });

  mountProfiles({
    profiles: {
      ...base,
      attach: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    },
  });

  await restartButton();
  fireEvent.click(screen.getByRole("button", { name: "Profile ledger-api for 5 s" }));
  expect(screen.getByRole("button", { name: "Recording…" }).hasAttribute("disabled")).toBe(true);

  fireEvent.click(screen.getByRole("radio", { name: /Traces/ }));
  await openProfilesTab();

  expect(screen.getByRole("button", { name: "Recording…" }).hasAttribute("disabled")).toBe(true);

  // Switch away again while still pending, then let the refusal arrive while unmounted.
  fireEvent.click(screen.getByRole("radio", { name: /Traces/ }));
  await act(async () =>
    answer({
      ok: false,
      error: {
        code: "E-PROFILE-ATTACH-REFUSED",
        message: "This process is not registered.",
        fix: "Restart with profiling instead.",
      },
    })
  );
  await openProfilesTab();

  expect(screen.getByRole("alert").textContent).toContain("Restart with profiling instead.");
});

test("Profile for 5 s and Restart wait for Connected, exclude each other, and show one alert (15-2)", async () => {
  let finishAttach: (
    value: Awaited<ReturnType<NonNullable<ProfilesApi["attach"]>>>
  ) => void = () => {};

  const base = fixtureProfilesApi({ owned: [] });

  const { store } = mountProfiles({
    profiles: {
      ...base,
      attach: () =>
        new Promise((resolve) => {
          finishAttach = resolve;
        }),
    },
  });

  await restartButton();

  const attach = () =>
    screen.getByRole("button", { name: /Profile ledger-api for 5 s|Recording…/ });

  // Disconnected disables Profile for 5 s too.
  act(() => store.setState({ hosts: [hostIn("reconnecting", 1)] }));
  expect(attach().hasAttribute("disabled")).toBe(true);
  act(() => store.setState({ hosts: [hostIn("connected", 2)] }));
  expect(attach().hasAttribute("disabled")).toBe(false);

  // Attach pending disables Restart for the same pid.
  fireEvent.click(attach());
  expect(screen.getByTestId("profiles-restart").hasAttribute("disabled")).toBe(true);

  await act(async () =>
    finishAttach({
      ok: false,
      error: {
        code: "E-PROFILE-ATTACH-REFUSED",
        message: "This process is not registered.",
        fix: "Restart with profiling instead.",
      },
    })
  );
  expect(screen.getAllByRole("alert")).toHaveLength(1);

  // The attach's refusal belongs to ledger-api: it goes with its trace and comes back with it.
  act(() => selectTrace(AT, ERROR_TRACE.id));
  await waitFor(() =>
    expect(screen.getByTestId("profiles-restart").textContent).toContain("ledger-tests")
  );
  expect(screen.queryAllByRole("alert")).toHaveLength(0);
  act(() => selectTrace(AT, BIG_TRACE.id));
  await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(1));

  // Clicking Restart (which also fails because owned is empty) leaves at most one alert.
  fireEvent.click(screen.getByTestId("profiles-restart"));
  await waitFor(() =>
    expect(screen.getByTestId("profiles-refused").textContent).toContain(
      "Polaris didn't start this process"
    )
  );
  expect(screen.getAllByRole("alert")).toHaveLength(1);

  // Switching to another trace hides the previous target's refusal.
  act(() => selectTrace(AT, ERROR_TRACE.id));
  await waitFor(() =>
    expect(screen.getByTestId("profiles-restart").textContent).toContain("ledger-tests")
  );
  expect(screen.queryAllByRole("alert")).toHaveLength(0);
});

test("Restart pending disables Profile for 5 s for the same target (15-2)", async () => {
  const base = fixtureProfilesApi({ owned: [LEDGER_PID] });

  mountProfiles({ profiles: { ...base, restart: () => new Promise(() => undefined) } });
  fireEvent.click(await restartButton());

  expect(
    screen.getByRole("button", { name: "Profile ledger-api for 5 s" }).hasAttribute("disabled")
  ).toBe(true);
});

test("a restart whose call rejects shows why and frees both buttons, never staying pending (15-2)", async () => {
  const base = fixtureProfilesApi({ owned: [LEDGER_PID] });

  mountProfiles({
    profiles: { ...base, restart: () => Promise.reject(new Error("the bridge closed")) },
  });
  fireEvent.click(await restartButton());

  expect((await screen.findByTestId("profiles-refused")).textContent).toContain(
    "the bridge closed"
  );
  expect(screen.getByTestId("profiles-restart").hasAttribute("disabled")).toBe(false);
  expect(
    screen.getByRole("button", { name: "Profile ledger-api for 5 s" }).hasAttribute("disabled")
  ).toBe(false);
});

test("profileActionsViewOf never enables either action while busy or away and never shows two alerts (15-2)", () => {
  forEveryCombination(
    {
      attach: [...ACTION_STATES],
      restart: ["idle", "pending", "refused"],
      connected: [false, true],
      canAttach: [false, true],
    },
    (input) => {
      const view = profileActionsViewOf(input);
      const busy = input.attach === "pending" || input.restart === "pending";

      if (!input.connected || busy) {
        expect(view.attachDisabled).toBe(true);
        expect(view.restartDisabled).toBe(true);
      }

      if (!input.canAttach) expect(Predicate.isTagged(view.alert, "Attach")).toBe(false);

      if (busy) expect(Predicate.isTagged(view.alert, "None")).toBe(true);

      if (busy) return;

      // Each refusal shows when nothing is in flight; with none, no alert.
      if (input.canAttach && input.attach === "failed")
        expect(Predicate.isTagged(view.alert, "Attach")).toBe(true);

      if (input.restart === "refused" && input.attach === "idle")
        expect(Predicate.isTagged(view.alert, "Restart")).toBe(true);

      if (input.restart !== "refused" && input.attach !== "failed")
        expect(Predicate.isTagged(view.alert, "None")).toBe(true);
    }
  );
});
