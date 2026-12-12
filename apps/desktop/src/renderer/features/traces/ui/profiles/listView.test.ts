import type { ProfilesSnapshot, TraceDetail } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import type { Loaded } from "../../data/hooks.tsx";
import { fixtureTracesApi } from "../../preview/fixtureApi.ts";
import { BIG_TRACE, FIXTURE_SESSION } from "../../preview/fixtures.ts";
import { FIXTURE_PROFILES } from "../../preview/profiles.ts";
import {
  ProfileActions,
  ProfileListView,
  profileListOf,
  ProfileRecords,
  TargetRead,
  targetReadOf,
} from "./listView.ts";

const ERROR = { code: "E-X", message: "no" };

const SNAPSHOTS: ReadonlyArray<Loaded<ProfilesSnapshot>> = [
  { status: "loading" },
  { status: "ready", value: { profiles: [] } },
  { status: "ready", value: { profiles: FIXTURE_PROFILES } },
  { status: "failed", error: ERROR },
];

const TARGETS: ReadonlyArray<TargetRead> = [
  TargetRead.Reading(),
  TargetRead.None(),
  TargetRead.Failed({ error: ERROR }),
  TargetRead.Found({ target: { service: "ledger-api", pid: 4 } }),
];

const DOMAINS = {
  unavailable: [null, "Profiles need a newer daemon"],
  snapshot: SNAPSHOTS,
  open: [false, true],
  target: TARGETS,
};

type Input = Parameters<typeof profileListOf>[0];

const shownOf = (input: Input) => {
  const view = profileListOf(input);

  return ProfileListView.$is("Shown")(view) ? view : null;
};

const listed = (input: Input) =>
  input.snapshot.status === "ready" && input.snapshot.value.profiles.length > 0;

test("a Host without Profiles shows only the upgrade line", () => {
  forEveryCombination(DOMAINS, (input) => {
    expect(shownOf(input) === null).toBe(input.unavailable !== null);
  });
});

test("Restart and Profile show exactly when the target was found", () => {
  forEveryCombination(DOMAINS, (input) => {
    const shown = shownOf(input);
    const buttons = shown !== null && ProfileActions.$is("Buttons")(shown.actions);

    expect(buttons).toBe(input.unavailable === null && TargetRead.$is("Found")(input.target));
  });
});

test("'needs a trace' shows exactly when the list settled empty, nothing is open and there is no trace", () => {
  forEveryCombination(DOMAINS, (input) => {
    const shown = shownOf(input);
    const records = shown?.records;
    const hint = records !== undefined && ProfileRecords.$is("NoProfiles")(records) && records.hint;
    const empty = input.snapshot.status === "ready" && !listed(input);

    expect(hint).toBe(
      input.unavailable === null && empty && !input.open && TargetRead.$is("None")(input.target)
    );
  });
});

test("a failed target read is named only once the list settled with nothing recorded", () => {
  forEveryCombination(DOMAINS, (input) => {
    const shown = shownOf(input);
    const named = shown !== null && ProfileActions.$is("TargetFailed")(shown.actions);

    expect(named).toBe(
      input.unavailable === null &&
        TargetRead.$is("Failed")(input.target) &&
        input.snapshot.status === "ready" &&
        !listed(input) &&
        !input.open
    );
  });
});

test("the recordings region follows the list's read alone", () => {
  forEveryCombination(DOMAINS, (input) => {
    const shown = shownOf(input);

    if (shown === null) return;

    const expected = {
      loading: "Reading",
      failed: "Failed",
      ready: listed(input) ? "Recordings" : "NoProfiles",
    }[input.snapshot.status];

    expect<string>(shown.records._tag).toBe(expected);
  });
});

const got = await fixtureTracesApi("traces").get(
  { hostKey: "h", sessionId: FIXTURE_SESSION },
  BIG_TRACE.id
);

if (!got.ok) throw new Error("the fixtures hold the big trace");

const DETAIL = got.value;

const READY_NEWEST = { status: "ready", value: { traces: [DETAIL.summary] } } as const;

const NEWEST: ReadonlyArray<Loaded<{ readonly traces: ReadonlyArray<unknown> }>> = [
  { status: "loading" },
  { status: "ready", value: { traces: [] } },
  READY_NEWEST,
  { status: "failed", error: ERROR },
];

const LOADED: ReadonlyArray<Loaded<TraceDetail>> = [
  { status: "loading" },
  { status: "ready", value: DETAIL },
  { status: "failed", error: ERROR },
];

test("the target reads as Reading exactly while a read it depends on is in flight", () => {
  forEveryCombination(
    { open: [null, DETAIL], newest: NEWEST, loaded: LOADED },
    ({ open, newest, loaded }) => {
      const read = targetReadOf(open, newest, loaded);

      const waiting =
        open === null &&
        (newest.status === "loading" || (newest === READY_NEWEST && loaded.status === "loading"));

      expect(TargetRead.$is("Reading")(read)).toBe(waiting);
      expect(TargetRead.$is("Found")(read)).toBe(
        open !== null || (newest === READY_NEWEST && loaded.status === "ready")
      );
      expect(TargetRead.$is("Failed")(read)).toBe(
        open === null &&
          (newest.status === "failed" || (newest === READY_NEWEST && loaded.status === "failed"))
      );
    }
  );
});
