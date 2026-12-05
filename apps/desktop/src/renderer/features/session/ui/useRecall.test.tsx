import "../../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { Predicate } from "effect";
import { Actor, QueuedTurn, TurnId } from "@polaris/protocol";
import { at, sessionId } from "../../../store/fixtures.testing.ts";
import { emptySessionModel, type SessionModel } from "../../../store/sessionModel.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { nextQueued, queuedOutgoing } from "../model/outbox.ts";
import { patchSessionUi, readSessionUi, useSessionUi } from "../state.ts";
import { EDITING_CAPTION, useRecall } from "./useRecall.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

let keys = 0;

const owner = Actor.cases.Client.make({});

const queued = (id: string, prompt: string) =>
  new QueuedTurn({
    id: TurnId.make(id),
    sessionId,
    prompt,
    attachments: [],
    actor: owner,
    queuedAt: at,
    editedAt: null,
    approves: true,
  });

/** The hook over the real session UI store, as `SessionComposer` mounts it. */
const mount = (model: SessionModel = emptySessionModel) => {
  keys += 1;
  const uiKey = `recall-${keys}`;
  const bridge = installFakeBridge();

  const hook = renderHook(
    ({ m }: { m: SessionModel }) => {
      const ui = useSessionUi(uiKey);

      return useRecall(
        { hostKey: "h", uiKey, sessionId, model: m, viewer: { kind: "owner" } },
        ui.recall,
        ui.outbox
      );
    },
    { initialProps: { m: model } }
  );

  /** ↑ in the empty prompt: what the editor shows, typed into the draft as the editor does. */
  const up = (): string | null => {
    const before = readSessionUi(uiKey).recall;

    act(() => {
      const text = hook.result.current.take();

      if (text !== null) patchSessionUi(uiKey, () => ({ draft: text }));
    });
    const held = readSessionUi(uiKey).recall;

    return held === before ? null : (held?.text ?? null);
  };

  const settle = () => act(async () => Bun.sleep(5));

  const commands = () =>
    bridge.sent("dispatch").map(({ command }) => {
      if (Predicate.isTagged(command, "EditQueuedTurn"))
        return `edit ${command.turnId}: ${command.prompt}`;

      return Predicate.isTagged(command, "CancelQueuedTurn") ? `cancel ${command.turnId}` : "other";
    });

  return { uiKey, hook, bridge, up, settle, commands };
};

describe("↑ takes back a follow-up in the outbox (ENG-1134)", () => {
  const withOutbox = () => {
    const env = mount();
    const first = queuedOutgoing("run the tests", []);
    const second = queuedOutgoing("then lint", []);

    act(() => patchSessionUi(env.uiKey, () => ({ outbox: [first, second] })));

    return { ...env, first, second };
  };

  test("the newest comes back, held: it isn't sent while edited, and sending edits it", () => {
    const { uiKey, hook, up, second } = withOutbox();

    expect(up()).toBe("then lint");
    expect(hook.result.current.caption).toBe(EDITING_CAPTION);
    expect(
      nextQueued(readSessionUi(uiKey).outbox, readSessionUi(uiKey).recall?.id ?? null)?.text
    ).toBe("run the tests");

    act(() => void hook.result.current.submit("then lint and format"));
    const ui = readSessionUi(uiKey);

    expect(ui.outbox.map((e) => e.text)).toEqual(["run the tests", "then lint and format"]);
    expect(ui.outbox[1]?.id).toBe(second.id);
    expect(ui).toMatchObject({ draft: "", recall: null });
    expect(hook.result.current.caption).toBeNull();
  });

  test("clearing the draft cancels it", () => {
    const { uiKey, hook, up } = withOutbox();

    up();
    act(() => hook.result.current.onDraft(""));

    expect(readSessionUi(uiKey).outbox.map((e) => e.text)).toEqual(["run the tests"]);
    expect(readSessionUi(uiKey).recall).toBeNull();
  });

  test("a draft, or nothing waiting, leaves ↑ to history", () => {
    const { uiKey, up } = withOutbox();

    act(() => patchSessionUi(uiKey, () => ({ draft: "half typed" })));
    expect(up()).toBeNull();
    expect(mount().up()).toBeNull();
  });
});

describe("↑ takes back the viewer's Turn in a shared queue", () => {
  const model = (turns: ReadonlyArray<QueuedTurn>): SessionModel => ({
    ...emptySessionModel,
    queuedTurns: turns,
  });

  const shared = [queued("q1", "first"), queued("q2", "second")];

  test.each([
    ["sending a change edits it on the Host", "second, reworded", "edit q2: second, reworded"],
    ["sending it cleared cancels it", "", "cancel q2"],
  ])("%s", async (_, draft, sent) => {
    const { hook, up, settle, commands } = mount(model(shared));

    expect(up()).toBe("second");
    act(() => void hook.result.current.submit(draft));
    await settle();

    expect(commands()).toEqual([sent]);
  });

  test("an edit the Host refuses (it started) puts the text back in the draft", async () => {
    const { uiKey, hook, bridge, up, settle } = mount(model(shared));

    bridge.refuse("dispatch", { code: "Refused", message: "not queued" });
    up();
    act(() => void hook.result.current.submit("second, reworded"));
    await settle();

    expect(readSessionUi(uiKey).draft).toBe("second, reworded");
  });

  test("once it leaves the queue, the draft is a draft again", async () => {
    const { uiKey, hook, up, settle, commands } = mount(model(shared));

    up();
    hook.rerender({ m: model(shared.slice(0, 1)) });
    await settle();

    expect(readSessionUi(uiKey).recall).toBeNull();
    expect(hook.result.current.submit("second")).toBe(false);
    expect(commands()).toEqual([]);
  });
});
