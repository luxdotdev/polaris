import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { HostView } from "../../../../shared/api.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { SetupView, setupViewOf } from "./setupCard.ts";

const hostIn = (state: HostView["status"]["state"], info: boolean): HostView => {
  const base = hostView("studio", state);

  return {
    ...base,
    // SAFETY: the view reads only whether HostInfo is there.
    status: { ...base.status, host: info ? ({} as NonNullable<HostView["status"]["host"]>) : null },
  };
};

test("the setup card is live exactly when the Host is connected and has said who it is (06-6)", () => {
  forEveryCombination(
    {
      state: ["connected", "reconnecting", "offline", "needs-attention"],
      info: [false, true],
      starting: [false, true],
    },
    ({ state, info, starting }) => {
      const card = setupViewOf({ host: hostIn(state, info), starting });
      const live = state === "connected" && info;

      expect(SetupView.$is("Live")(card)).toBe(live);

      if (SetupView.$is("Live")(card)) expect(card.starting).toBe(starting);
    }
  );
});
