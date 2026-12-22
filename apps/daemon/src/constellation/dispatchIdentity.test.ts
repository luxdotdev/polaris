import { describe, expect, test } from "bun:test";
import { WorkerPlacement } from "@polaris/protocol";
import { C, CID, HOST } from "../engine/constellation.testing.ts";
import { dispatchCommandId } from "./dispatchIdentity.ts";
import { windowCommandId } from "./windowId.ts";
import { loopedReview } from "./sweeps/loop.testing.ts";
import { SR } from "./sweeps/testing.ts";

const CALL_ID = /^mcp:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("a Dispatch's command id (ENG-1224)", () => {
  test("a paired review Task's next Round counts its pairs' ended Attempts", () => {
    const { record } = loopedReview();
    const call = windowCommandId(crypto.randomUUID());

    const id = dispatchCommandId(
      record.graph,
      call,
      C.Dispatch.make({
        constellationId: CID,
        tasks: [{ taskId: SR, worker: WorkerPlacement.cases.New.make({ hostId: HOST }) }],
      })
    );

    expect(record.graph.attempts.some((a) => a.taskId === SR)).toBe(false);
    expect(id).not.toBe(call);
    expect(id).toMatch(CALL_ID);
  });
});
