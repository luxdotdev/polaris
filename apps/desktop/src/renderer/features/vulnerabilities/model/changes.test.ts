/** Exhaustive enumeration of record-detail dismiss/reopen view states (15-8, ENG-1524). */
import { VulnerabilityId, WorkspaceId } from "@polaris/protocol";
import { actionMachine } from "@polaris/view-state";
import { forEveryCombination, walkMachine } from "@polaris/view-state/testing";
import { Option } from "effect";
import { expect, test } from "bun:test";
import {
  AlertView,
  type ChangeFailure,
  createRecordChangesStore,
  detailActionViewOf,
} from "./changes.ts";

const offeredFor = (status: string, hasProposal: boolean) => ({
  dismiss: status === "open",
  acceptProposal: status === "open" && hasProposal,
  reopen: status === "dismissed",
});

test("detailActionViewOf never duplicates an alert, drops obsolete refusals and offers nothing while pending or away", () => {
  const checked = forEveryCombination(
    {
      state: ["idle", "pending", "done", "failed"],
      failureKind: ["none", "dismiss", "reopen"],
      status: ["open", "fixed", "dismissed"],
      hasProposal: [false, true],
      menuOpen: [false, true],
      hostAway: [false, true],
    },
    ({ state, failureKind, status, hasProposal, menuOpen, hostAway }) => {
      const failure: ChangeFailure | null =
        failureKind === "none" ? null : { action: failureKind, message: "Refused" };

      const view = detailActionViewOf({ state, failure, status, hasProposal, menuOpen, hostAway });
      const offered = offeredFor(status, hasProposal);

      expect(view.pending).toBe(state === "pending");

      for (const control of ["dismiss", "acceptProposal", "reopen"] as const) {
        const shown = view[control];

        if (!offered[control]) expect(shown).toBe("hidden");
        else if (state === "pending") expect(shown).toBe("pending");
        else expect(shown).toBe(hostAway ? "unavailable" : "ready");
      }

      const relevant =
        state === "failed" &&
        ((failureKind === "dismiss" && status === "open") ||
          (failureKind === "reopen" && status === "dismissed"));

      if (!relevant) {
        expect(AlertView.$is("None")(view.alert)).toBe(true);

        return;
      }

      if (menuOpen && status === "open") {
        expect(view.alert).toEqual(AlertView.InMenu({ message: "Refused" }));
      } else {
        expect(view.alert).toEqual(AlertView.UnderActions({ message: "Refused" }));
      }
    }
  );

  expect(checked).toBe(288);
});

test("walking the underlying actionMachine never leaves pending on a second submit", () => {
  const machine = actionMachine<string, ChangeFailure>();

  const walk = walkMachine(machine, {
    events: [
      { type: "submit", attempt: 1 },
      { type: "succeed", attempt: 1, value: "ok" },
      { type: "fail", attempt: 1, error: { action: "dismiss", message: "Refused" } },
      { type: "reset" },
    ],
  });

  expect([...new Set(walk.states.map((s) => s.value))]).toEqual([
    "idle",
    "pending",
    "done",
    "failed",
  ]);

  for (const snapshot of walk.states) {
    const view = detailActionViewOf({
      state: snapshot.value,
      failure: Option.getOrNull(snapshot.context.error),
      status: "open",
      hasProposal: true,
      menuOpen: true,
      hostAway: false,
    });

    if (snapshot.value === "pending") {
      expect(view.dismiss).toBe("pending");
      expect(view.acceptProposal).toBe("pending");
    }

    if (snapshot.value !== "failed") expect(AlertView.$is("None")(view.alert)).toBe(true);
  }

  for (const edge of walk.edges) {
    if (edge.state.value === "pending" && edge.event.type === "submit") {
      expect(edge.nextState.value).toBe("pending");
      expect(edge.nextState.context.attempt).toBe(edge.state.context.attempt);
    }
  }
});

test("recordChanges keys refusals per record so V-1 never bleeds onto V-7", async () => {
  const store = createRecordChangesStore();
  const at = { hostKey: "local", workspaceId: WorkspaceId.make("w-parcelbox") };
  const v1 = VulnerabilityId.make("V-1");
  const v7 = VulnerabilityId.make("V-7");

  await store.dismiss(
    {
      dismiss: async () => ({
        ok: false,
        error: { code: "Conflict", message: "Refused on V-1" },
      }),
    },
    at,
    v1,
    "false-positive",
    null,
    null
  );

  expect(store.get(at, v1).value).toBe("failed");
  expect(Option.getOrNull(store.get(at, v1).context.error)).toEqual({
    action: "dismiss",
    message: "Refused on V-1",
  });
  expect(store.get(at, v7).value).toBe("idle");
  expect(Option.isNone(store.get(at, v7).context.error)).toBe(true);
});
