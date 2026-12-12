import { HARNESS_CATALOGUE } from "@polaris/protocol";
import { RefusableView } from "@polaris/view-state";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import { Option } from "effect";
import type { Availability } from "../model.ts";
import { Found, foundOf, type HarnessCheck } from "./found.ts";

const SOME: Availability = {
  checkedAt: "2026-12-11T00:00:00.000Z",
  harnesses: [
    {
      harness: "codex",
      status: "ready",
      version: "0.52.0",
      minVersion: "0.40.0",
      olderThanTested: null,
      detail: null,
      signInArgv: null,
      signInKind: null,
      permissionModes: ["supervised"],
    },
  ],
};

/** What a real Daemon answers with nothing installed: every catalogue Harness, not installed. */
const NONE: Availability = {
  checkedAt: "2026-12-11T00:00:00.000Z",
  harnesses: HARNESS_CATALOGUE.map((entry) => ({
    harness: entry.kind,
    status: "not-installed" as const,
    version: null,
    minVersion: entry.minVersion,
    olderThanTested: null,
    detail: null,
    signInArgv: null,
    signInKind: null,
    permissionModes: [],
  })),
};

const ANSWERS = {
  none: Option.none<Availability>(),
  empty: Option.some(NONE),
  some: Option.some(SOME),
};

const checkOf = (
  kind: "loading" | "ready" | "empty" | "failed" | "refused" | "away" | "unsupported",
  connection: "reconnecting" | "offline" | "needs-attention",
  answer: keyof typeof ANSWERS
): HarnessCheck | null => {
  const last = ANSWERS[answer];
  const value = Option.getOrNull(last);

  switch (kind) {
    case "loading":
      return RefusableView.Loading();
    case "ready":
      return value === null ? null : RefusableView.Ready({ value });
    case "empty":
      return RefusableView.Empty();
    case "failed":
      return RefusableView.Failed({ error: "timeout", last });
    case "refused":
      return RefusableView.Refused({ error: "unsupported", last });
    case "away":
      return RefusableView.Away({ connection, last });
    case "unsupported":
      return "unsupported";
  }
};

test("the Welcome says what it found exactly when it knows (07-7)", () => {
  forEveryCombination(
    {
      kind: ["loading", "ready", "empty", "failed", "refused", "away", "unsupported"],
      connection: ["reconnecting", "offline", "needs-attention"],
      answer: ["none", "empty", "some"],
      sshHosts: [null, 0, 3],
    },
    ({ kind, connection, answer, sshHosts }) => {
      const check = checkOf(kind, connection, answer);

      if (check === null) return;
      const tag = foundOf({ check, sshHosts })._tag;
      const away = kind === "away";
      const known = kind === "ready" || (away && answer !== "none");
      const emptyAnswer = answer === "empty";

      const couldNot =
        kind === "failed" ||
        kind === "empty" ||
        kind === "refused" ||
        kind === "unsupported" ||
        (away && connection === "needs-attention");

      expect(tag === "CouldNotLook").toBe(couldNot);
      expect(tag === "Found").toBe(!couldNot && known && !(emptyAnswer && sshHosts === null));
      expect(tag === "Looking").toBe(!couldNot && (!known || (emptyAnswer && sshHosts === null)));
    }
  );
});

test("a found answer carries the ssh hosts it was read with", () => {
  const view = foundOf({ check: RefusableView.Ready({ value: SOME }), sshHosts: 3 });

  expect(view).toEqual(Found.Found({ availability: SOME, sshHosts: 3 }));
});

test("an away check keeps the last answer and the ssh hosts it was read with", () => {
  forEveryCombination(
    { connection: ["reconnecting", "offline"] as const, sshHosts: [null, 0, 3] },
    ({ connection, sshHosts }) => {
      const check = RefusableView.Away({ connection, last: Option.some(SOME) });

      expect(foundOf({ check, sshHosts })).toEqual(Found.Found({ availability: SOME, sshHosts }));
    }
  );
});

test("a check that couldn't look keeps the ssh hosts for the footer", () => {
  forEveryCombination(
    {
      kind: ["empty", "failed", "refused", "unsupported", "no-host"] as const,
      sshHosts: [null, 4],
    },
    ({ kind, sshHosts }) => {
      const check: HarnessCheck =
        kind === "no-host" ? "no-host" : (checkOf(kind, "offline", "none") ?? "unsupported");

      expect(foundOf({ check, sshHosts })).toEqual(Found.CouldNotLook({ sshHosts }));
    }
  );
});
