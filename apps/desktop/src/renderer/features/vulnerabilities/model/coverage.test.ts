import { expect, test } from "bun:test";
import { Sweep, SweepCoverage, SweepId, SessionId, WorkspaceId } from "@polaris/protocol";
import { coverageShort, uncheckedParts } from "./coverage.ts";

const sweep = (n: number, clean: ReadonlyArray<string>, notChecked: ReadonlyArray<string>) =>
  new Sweep({
    id: SweepId.make(`S-${n}`),
    workspaceId: WorkspaceId.make("w"),
    sessionId: SessionId.make(`s-${n}`),
    harness: "codex",
    model: null,
    source: null,
    scope: "api",
    coverage: new SweepCoverage({ clean, notChecked }),
    found: [],
    noLongerFound: [],
    fixed: [],
    startedAt: "2026-12-04T10:00:00.000Z",
    endedAt: "2026-12-04T11:00:00.000Z",
  });

test("a part stays unchecked until any sweep checks it, listed once, newest report first", () => {
  const sweeps = [
    sweep(1, [], ["api/billing/", "api/admin/import.ts"]),
    sweep(2, ["api/billing/"], ["workers/", "api/admin/import.ts"]),
  ];

  expect(uncheckedParts(sweeps)).toEqual(["workers/", "api/admin/import.ts"]);
});

test("a row counts found parts as checked", () => {
  expect(coverageShort({ clean: 19, found: 4, notChecked: 3 })).toBe("23 of 26 checked");
});
