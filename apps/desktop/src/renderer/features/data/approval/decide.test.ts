import { ApprovalRequest, RequestId, SessionId, TurnId } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { hostApprovalKey } from "../../../../shared/approvalKey.ts";
import { FIXTURE_DATA_TARGET } from "../preview/fixtures.ts";
import { covers, coveredPending, offersAlwaysAllow, offersRemember, sameTarget } from "./decide.ts";

const of = (kind: ApprovalRequest["kind"], extra: Partial<ApprovalRequest> = {}) =>
  new ApprovalRequest({
    id: RequestId.make("r1"),
    sessionId: SessionId.make("s1"),
    turnId: TurnId.make("t1"),
    kind,
    title: "t",
    detail: null,
    options: [],
    openedAt: "2026-11-10T12:00:00.000Z",
    ...extra,
  });

// The inbox, hover card and constellation rows offer "Always here" from this.
test("headed input is never offered Always allow; an app and a command are", () => {
  expect(offersAlwaysAllow(of("headed-input"), false)).toBe(false);
  expect(offersAlwaysAllow(of("app"), false)).toBe(true);
  expect(offersAlwaysAllow(of("command"), false)).toBe(true);
});

test("a Grant asked each time is never offered Always allow (ENG-1793)", () => {
  const grant = {
    kind: "schedule",
    action: "schedules.cancel",
    targetSessionId: null,
    rememberable: false,
  } as const;

  expect(offersAlwaysAllow(of("grant", { grant }), false)).toBe(false);
});

// The Host refuses a Teammate's remembered Allow, so no card offers one on a shared Host.
test("a Teammate is offered Approve and Deny only, on a session shared with them", () => {
  expect(
    [offersAlwaysAllow(of("command"), true), offersRemember(of("command"), true)].concat(
      offersRemember(of("command"), false)
    )
  ).toEqual([false, false, true]);
});

describe("a target approval on one provider branch never covers another (V-390)", () => {
  const server = {
    sourceId: "app",
    sourceName: "app",
    engine: "postgres",
    host: "/tmp/pg-socket",
    port: 5432,
    database: "app",
    user: "reader",
  } as const;

  const on = (name: string) => ({ ...server, branch: { provider: "neon", name } }) as const;

  test.each([
    ["the same branch", on("ep-staging"), on("ep-staging"), true],
    ["another branch", on("ep-staging"), on("ep-production"), false],
    ["a branch, asked without one", on("ep-staging"), server, false],
    ["no branch, asked on one", server, on("ep-production"), false],
    [
      "another provider's branch of that name",
      on("main"),
      { ...server, branch: { provider: "planetscale", name: "main" } },
      false,
    ],
  ] as const)("%s", (_case, granted, asked, same) => {
    expect(sameTarget(granted, asked)).toBe(same);
    expect(covers(granted, "target", asked)).toBe(same);
  });

  test("a server approval covers every branch, as its card says", () => {
    expect(covers(on("ep-staging"), "server", on("ep-production"))).toBe(true);
  });
});

test("the settler leaves a request on another branch pending after a branch's Approve (V-390)", () => {
  const on = (name: string) =>
    ({ ...FIXTURE_DATA_TARGET, branch: { provider: "planetscale", name } }) as const;

  const asking = (id: string, name: string) =>
    of("tool", { id: RequestId.make(id), dataSource: on(name) });

  const same = asking("r-v390-same", "staging");
  const other = asking("r-v390-other", "main");
  const covering = new Set([same, other].map((r) => hostApprovalKey("local", r)));
  const pending = [same, other].map((request) => ({ sessionId: request.sessionId, request }));
  const grant = { hostKey: "local", target: on("staging"), scope: "target", covering } as const;

  expect(coveredPending("local", pending, [grant]).map((p) => p.request.id)).toEqual([same.id]);
});
