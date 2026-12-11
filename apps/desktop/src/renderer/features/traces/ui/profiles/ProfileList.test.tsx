import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { TracesApi } from "../../data/api.ts";
import type { ProfilesApi } from "../../data/profilesApi.ts";
import { fixtureTracesApi } from "../../preview/fixtureApi.ts";
import { fixtureProfilesApi } from "../../preview/profiles.ts";
import { mountProfiles, openProfilesTab } from "../profile/profiles.testing.tsx";
import { resetAttaches } from "./attach.ts";

afterEach(() => {
  cleanup();
  resetAttaches();
});

const HINT = "Restart with profiling needs a trace from the running service";

const profilesAnswering = (
  answer: (on: Parameters<ProfilesApi["watch"]>[1]) => void
): ProfilesApi => ({
  ...fixtureProfilesApi(),
  watch: (_at, on) => {
    answer(on);

    return () => undefined;
  },
});

const NO_PROFILES = profilesAnswering((on) => on.next({ profiles: [] }));

const PROFILES_STALLED = profilesAnswering(() => undefined);

const PROFILES_FAILED = profilesAnswering((on) =>
  on.end?.({ code: "E-PROFILES", message: "The profiles store is locked" })
);

/** The fixture traces, but the newest-trace read never answers. */
const newestStalled = (): TracesApi => {
  const base = fixtureTracesApi("traces");

  return {
    ...base,
    watch: (at, filter, on) => (filter?.limit === 1 ? () => undefined : base.watch(at, filter, on)),
  };
};

/** The fixture traces, but reading the newest trace's spans fails. */
const newestUnreadable = (): TracesApi => ({
  ...fixtureTracesApi("traces"),
  get: () =>
    Promise.resolve({
      ok: false,
      error: { code: "E-TRACE-NOT-FOUND", message: "The newest trace was pruned" },
    }),
});

const quiet = () => screen.queryAllByTestId("profiles-quiet").map((q) => q.textContent);

test("while the newest trace is still being read, the 'needs a trace' hint doesn't show (15-1)", async () => {
  mountProfiles({ profiles: NO_PROFILES, traces: newestStalled(), open: null });
  await openProfilesTab();
  await screen.findByText("No profiles yet");

  expect(screen.queryByTestId("profiles-no-target")).toBeNull();
  expect(screen.queryByTestId("profiles-restart")).toBeNull();
});

test("while the recordings are being read, the list says so and the hint waits", async () => {
  mountProfiles({ profiles: PROFILES_STALLED, scene: "empty", open: null });
  await openProfilesTab();

  expect(await screen.findByTestId("profiles-reading")).toBeTruthy();
  expect(screen.queryByTestId("profiles-no-target")).toBeNull();
});

test("a failed list with no target shows only the failure", async () => {
  mountProfiles({ profiles: PROFILES_FAILED, scene: "empty", open: null });
  await openProfilesTab();
  await screen.findByText("The profiles store is locked");

  expect(screen.queryByTestId("profiles-no-target")).toBeNull();
});

test("a failed list keeps Restart with profiling above the failure when there is a target", async () => {
  mountProfiles({ profiles: PROFILES_FAILED, open: null });
  await openProfilesTab();

  expect(await screen.findByTestId("profiles-restart")).toBeTruthy();
  expect(quiet()).toEqual(["The profiles store is locked"]);
});

test("no recordings and no target read as one line, not two", async () => {
  mountProfiles({ profiles: NO_PROFILES, scene: "empty", open: null });
  await openProfilesTab();
  await screen.findByTestId("profiles-no-target");

  expect(quiet()).toEqual([]);
  expect(screen.getByTestId("profiles-no-target").textContent).toBe(`No profiles yet. ${HINT}`);
});

test("a newest trace that can't be read says so instead of claiming there is no trace", async () => {
  mountProfiles({ profiles: NO_PROFILES, traces: newestUnreadable(), open: null });
  await openProfilesTab();

  await waitFor(() =>
    expect(screen.getByTestId("profiles-target-failed").textContent).toContain(
      "The newest trace was pruned"
    )
  );
  expect(screen.queryByTestId("profiles-no-target")).toBeNull();
});
