import { describe, expect, test } from "bun:test";
import { RefactorController } from "./controller.ts";
import { RefactorCoordinator } from "./coordinator.ts";
import { type DraftGroup, previewFingerprint } from "./group.ts";
import { needsUser } from "./lifetime.ts";
import { memoryGroups } from "./storage.ts";
import { doc, fixture, proposal } from "./testing.ts";
import { PreviewRegion, refactorViewOf, StripRegion } from "./view.ts";

const MANY = ["/checkout/a", "/checkout/b", "/checkout/c"];

/** A multi-file rename that stopped partway: the recovery strip's case. */
const partial = async (id = "half-moved"): Promise<DraftGroup> => {
  const shared = proposal();

  return {
    format: 2,
    id,
    operationId: `${id}-operation`,
    hostKey: "host",
    revision: 0,
    updatedAt: Date.now() - 60_000,
    fingerprint: await previewFingerprint(shared),
    proposal: shared,
    originals: MANY.map((path) => doc(path, "before", false)),
    documents: MANY.map((path) => doc(path, "after", false)),
    touched: MANY,
    state: "partial",
    outcome: null,
    message: "",
  };
};

/** A promise the test settles. */
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));

  return { opened, open };
};

const settle = (promise: Promise<unknown>) =>
  promise.then(
    () => "resolved",
    (cause: unknown) => `rejected: ${String(cause)}`
  );

describe("the refactor controller's flow (05-6)", () => {
  test("a new preview offered over a group that needs the user keeps that group", async () => {
    const f = fixture();

    const controller = new RefactorController(
      "host",
      new RefactorCoordinator(memoryGroups(), f.port, "utf-16")
    );

    const group = await partial();
    controller.state.setState({ group });

    await controller.offer(f.proposal);

    expect(controller.state.getState().preview).not.toBeNull();
    expect(controller.state.getState().group?.id).toBe(group.id);
    await controller.reject();
    expect(controller.state.getState().group?.id).toBe(group.id);
  });

  test("a second code action while the first is previewed is refused, never dropped", async () => {
    const f = fixture();
    const coordinator = new RefactorCoordinator(memoryGroups(), f.port, "utf-16");
    const controller = new RefactorController("host", coordinator);
    const held = gate();
    const preview = coordinator.preview.bind(coordinator);
    coordinator.preview = async (p) => {
      await held.opened;

      return preview(p);
    };

    const action = { ...f.proposal, origin: "code-action" as const };

    const first = settle(controller.applyAction(action));
    const second = settle(controller.applyAction(action));
    held.open();

    expect(await first).toBe("resolved");
    expect(await second).toContain("Finish the current refactor preview first.");
    expect(f.calls).toEqual(["accept", "publish:applied"]);
  });

  test("a restore that answers after an accept never writes over the accept's group", async () => {
    const f = fixture();
    const store = memoryGroups();
    const stuck = await partial();
    await store.commit(stuck, null);
    const held = gate();
    let holdNext = false;

    const port = {
      ...f.port,
      authority: async () => {
        if (holdNext) {
          holdNext = false;
          await held.opened;
        }

        return proposal().fence.context;
      },
    };

    const controller = new RefactorController(
      "host",
      new RefactorCoordinator(store, port, "utf-16")
    );

    await controller.offer(f.proposal);
    holdNext = true;
    const restoring = controller.restore();
    await controller.accept();
    const accepted = controller.state.getState().group;
    expect(accepted?.state).toBe("applied");
    held.open();
    await restoring;

    expect(controller.state.getState().group?.id).toBe(accepted?.id);
    expect(needsUser(stuck)).toBe(true);
  });

  test("a restore that fails while a preview shows leaves Accept alone and tells the strip", async () => {
    const f = fixture();
    const store = memoryGroups();

    const controller = new RefactorController(
      "host",
      new RefactorCoordinator(
        { ...store, list: () => Promise.reject(new Error("Couldn't read recovery.")) },
        f.port,
        "utf-16"
      )
    );

    await controller.offer(f.proposal);
    expect(await settle(controller.restore())).toContain("Couldn't read recovery.");

    const { preview } = refactorViewOf(controller.state.getState());

    expect(PreviewRegion.$is("Shown")(preview) && [preview.busy, preview.failure]).toEqual([
      false,
      "none",
    ]);
    await controller.accept();
    expect(controller.state.getState().group?.state).toBe("applied");
    expect(refactorViewOf(controller.state.getState()).strip).toEqual(
      StripRegion.Failure({ error: "Couldn't read recovery.", busy: false })
    );
  });
});
