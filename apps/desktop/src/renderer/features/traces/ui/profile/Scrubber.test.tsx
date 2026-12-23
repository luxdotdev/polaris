import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { profileSelection, selectProfile, setFlameWindow } from "../../model/profile/store.ts";
import { selectTrace } from "../../model/store.ts";
import { LEDGER_PROFILE } from "../../preview/profiles.ts";
import { AT, mountProfiles, resetProfilesTest } from "./profiles.testing.tsx";

afterEach(resetProfilesTest);

const LEDGER_MS = 12_400;

/** ledger-api's recording opened with no trace, so it owns the main area. */
const openAlone = async () => {
  mountProfiles();
  act(() => {
    selectTrace(AT, null);
    selectProfile(AT, LEDGER_PROFILE);
  });

  return screen.findByTestId("minimap");
};

const names = () => screen.getAllByTestId("hot-function-name").map((name) => name.textContent);

test("the scrubber's keyboard moves the range the flame chart and minimap share", async () => {
  const minimap = await openAlone();
  const start = within(minimap).getByRole("slider", { name: "Range start" });
  const end = within(minimap).getByRole("slider", { name: "Range end" });
  const range = within(minimap).getByRole("slider", { name: "Range" });

  // Tab order: left handle, window, right handle.
  expect(within(minimap).getAllByRole("slider")).toEqual([start, range, end]);

  fireEvent.keyDown(start, { key: "ArrowRight" });
  expect(profileSelection(AT).window).toEqual({ from: 124, to: LEDGER_MS });
  fireEvent.keyDown(end, { key: "ArrowLeft", shiftKey: true });
  expect(profileSelection(AT).window?.to).toBeCloseTo(LEDGER_MS - 1240, 6);
  fireEvent.keyDown(range, { key: "Home" });
  expect(profileSelection(AT).window?.from).toBe(0);
  expect(screen.getByTestId("profile-window").textContent).toBe("0–11 s");
  // The flame chart follows the same window: 0 there shows it all, as it does here.
  fireEvent.keyDown(screen.getByTestId("flame-chart"), { key: "0" });
  expect(profileSelection(AT).window).toEqual({ from: 0, to: LEDGER_MS });
  expect(screen.queryByTestId("profile-show-all")).toBeNull();
  fireEvent.keyDown(start, { key: "End" });
  expect(screen.getByTestId("profile-show-all")).not.toBeNull();
  fireEvent.keyDown(start, { key: "0" });
  expect(profileSelection(AT).window).toEqual({ from: 0, to: LEDGER_MS });
});

test("hot functions and the legend are recomputed for the range, by self time unless asked", async () => {
  await openAlone();

  // The whole recording: handshake spends the most time itself; recalculateOverdue holds the most.
  expect(screen.getByTestId("hot-by-self").getAttribute("aria-checked")).toBe("true");
  expect(names()[0]).toBe("handshake");
  fireEvent.click(screen.getByTestId("hot-by-total"));
  expect(names()[0]).toBe("recalculateOverdue");
  expect(screen.getByTestId("hot-functions-kicker").textContent).toBe("Hot functions · 0–12.4 s");

  // The last 80 ms are the wait after the last request: only (idle) ran there.
  act(() => setFlameWindow(AT, { from: 12_320, to: LEDGER_MS }));
  expect(await screen.findByText("Hot functions · 12.32–12.40 s")).not.toBeNull();
  expect(names()).toEqual(["(idle)"]);
  const legend = screen.getByTestId("legend");

  expect(
    within(legend)
      .getAllByRole("listitem")
      .map((item) => item.textContent)
  ).toEqual(["Your code0%", "Dependencies0%", "Runtime0%", "Idle100%"]);
});

test("a Profile docks under a trace it overlaps, maximizes, and owns the area beside one it doesn't", async () => {
  mountProfiles();
  await screen.findByTestId("waterfall");
  act(() => selectProfile(AT, LEDGER_PROFILE));
  const docked = await screen.findByTestId("profile-panel");

  expect(docked.dataset["place"]).toBe("docked");
  expect(screen.getByTestId("minimap-trace-mark")).not.toBeNull();
  // It opens on the stretch the trace shares, and says so.
  expect(screen.getByTestId("profile-range-row").textContent).toContain("this trace's stretch");
  fireEvent.click(screen.getByRole("button", { name: "Maximize the profile" }));
  expect(screen.getByTestId("profile-panel").dataset["place"]).toBe("main");
  fireEvent.click(screen.getByRole("button", { name: "Dock the profile under the trace" }));
  expect(screen.getByTestId("profile-panel").dataset["place"]).toBe("docked");
  expect(screen.queryByTestId("profile-back-to-trace")).toBeNull();

  // A recording from another day shares nothing with the open trace.
  act(() => selectProfile(AT, { ...LEDGER_PROFILE, startedAt: "2020-01-02T09:00:00.000Z" }));
  const back = await screen.findByTestId("profile-back-to-trace");

  expect(screen.getByTestId("profile-panel").dataset["place"]).toBe("main");
  expect(back.textContent).toContain("Back to trace");
  expect(screen.queryByRole("button", { name: "Maximize the profile" })).toBeNull();
  fireEvent.click(back);
  expect(profileSelection(AT).profile).toBeNull();
});

test("Maximize and Dock leave focus on the toggle that moves the panel back", async () => {
  mountProfiles();
  await screen.findByTestId("waterfall");
  act(() => selectProfile(AT, LEDGER_PROFILE));
  const maximize = await screen.findByRole("button", { name: "Maximize the profile" });

  act(() => maximize.focus());
  fireEvent.click(maximize);
  const dock = screen.getByRole("button", { name: "Dock the profile under the trace" });

  expect(document.activeElement).toBe(dock);
  fireEvent.click(dock);
  const again = screen.getByRole("button", { name: "Maximize the profile" });

  expect(document.activeElement).toBe(again);
  // A pointer that never focused the toggle leaves focus where it was.
  act(() => again.blur());
  fireEvent.click(again);
  expect(document.activeElement).toBe(document.body);
});
