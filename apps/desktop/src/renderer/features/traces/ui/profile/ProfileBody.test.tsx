import { act, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ProfilesApi } from "../../data/profilesApi.ts";
import { selectProfile } from "../../model/profile/store.ts";
import {
  buildProfile,
  FIXTURE_PROFILES,
  fixtureProfilesApi,
  LEDGER_PROFILE,
} from "../../preview/profiles.ts";
import { RECORDING_FAILED } from "./bodyView.ts";
import { hostIn, mountProfiles, resetProfilesTest } from "./profiles.testing.tsx";

afterEach(resetProfilesTest);

const failedProfile = () => {
  const found = FIXTURE_PROFILES.find((p) => p.status === "failed");

  if (found === undefined) throw new Error("the fixtures hold a failed recording");

  return found;
};

const panel = () => screen.findByTestId("profile-panel");

test("a failed recording whose read is still in flight says it failed, not 'Reading the profile…'", async () => {
  const { at } = mountProfiles({ profiles: fixtureProfilesApi({ stall: true }) });

  await screen.findByTestId("waterfall");
  act(() => selectProfile(at, failedProfile()));

  const shown = await panel();

  expect(within(shown).queryByTestId("profile-reading")).toBeNull();
  expect(within(shown).getByTestId("profile-failed").textContent).toContain(RECORDING_FAILED);
});

test("a failed recording never shows a flame chart or offers to add it, even if a read answered", async () => {
  const failed = failedProfile();
  const base = fixtureProfilesApi();

  const answering: ProfilesApi = {
    ...base,
    get: async (_at, id) =>
      id === failed.id
        ? {
            ok: true,
            value: buildProfile(failed, [{ fn: "recalculateOverdue", at: 0, ms: 10 }]),
          }
        : base.get(_at, id),
  };

  const { at } = mountProfiles({ profiles: answering });

  await screen.findByTestId("waterfall");
  act(() => selectProfile(at, failed));
  const shown = await panel();

  await within(shown).findByTestId("profile-failed");
  expect(within(shown).queryByTestId("flame-chart")).toBeNull();
  expect(within(shown).queryByTestId("profile-add-to-session")).toBeNull();
});

test("a read in flight when the Host drops says the Host is away instead of reading forever", async () => {
  const { at, store } = mountProfiles({ profiles: fixtureProfilesApi({ stall: true }) });

  await screen.findByTestId("waterfall");
  act(() => selectProfile(at, LEDGER_PROFILE));
  const shown = await panel();

  await within(shown).findByTestId("profile-reading");
  act(() => store.setState({ hosts: [hostIn("reconnecting", 1)] }));

  expect(within(shown).queryByTestId("profile-reading")).toBeNull();
  expect(within(shown).getByTestId("profile-away").textContent).toContain(
    "Reconnecting to Vega Studio…"
  );

  // Only Reconnecting promises to come back by itself.
  act(() => store.setState({ hosts: [hostIn("offline", 1)] }));
  expect(within(shown).getByTestId("profile-away").textContent).toBe(
    "Vega Studio is offlinePolaris keeps trying; the profile is read once its daemon answers."
  );
  act(() => store.setState({ hosts: [hostIn("needs-attention", 1)] }));
  expect(within(shown).getByTestId("profile-away").textContent).toBe(
    "Vega Studio needs attentionSettings → Hosts says what happened; the profile is read once it’s connected."
  );
});
