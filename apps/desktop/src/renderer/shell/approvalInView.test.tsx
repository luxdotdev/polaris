import { hostApprovalKey } from "../../shared/approvalKey.ts";
import "../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../app/slots.tsx";
import { act, cleanup, render, within, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ApprovalRequest, SessionId, TurnId } from "@polaris/protocol";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { Commands, Decisions } from "../commands.ts";
import { standInBridge } from "../features/bridge.ts";
import { setApprovalScope } from "../features/data/approval/decide.ts";
import { FIXTURE_SESSIONS, fixtureDataApproval } from "../features/data/preview/fixtures.ts";
import { DATA_AT, dataHost, dataHostModel } from "../features/data/preview/scene.ts";
import { createCommandRegistry } from "../routes/commands.ts";
import { createNavigation, disposeNavigations, settle } from "../routes/navigation.testing.ts";
import { type AppState, type Connection, initialState } from "../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../test/bridge.testing.ts";
import { REVEAL_APPROVAL, useShownApproval } from "./approvalInView.ts";
import { shellCommands } from "./commands.ts";

// Bound at call time: a top-level `screen` binds before dom.testing.ts gives a document.
const screen = { get: () => within(document.body) };

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  disposeNavigations();
});

let next = 0;

/** Data Source Approvals on two sources, in one session. */
const requests = (count: number): ReadonlyArray<ApprovalRequest> =>
  Array.from({ length: count }, (_, i) =>
    fixtureDataApproval(FIXTURE_SESSIONS.backfill.id, TurnId.make("turn-5"), undefined, {
      id: `r-view-${++next}`,
      dataSource: { database: `db${i}` },
    })
  );

const Card = ({ request }: { readonly request: ApprovalRequest }) => (
  <section ref={useShownApproval(hostApprovalKey(DATA_AT.hostKey, request))}>
    <button type="button">{`Approve ${request.sessionId} ${request.id}`}</button>
  </section>
);

/** The shell's commands, Backfill currency selected with `pending` waiting and their cards shown. */
const mount = (pending: ReadonlyArray<ApprovalRequest>, shown = pending) => {
  const model = dataHostModel();
  const sessions = new Map(model.sessions);
  const backfill = sessions.get(FIXTURE_SESSIONS.backfill.id);

  if (backfill === undefined) throw new Error("No backfill session in the scene");
  sessions.set(backfill.session.id, { ...backfill, pendingApprovals: pending });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [dataHost()],
    hostModels: { [DATA_AT.hostKey]: { ...model, sessions } },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  commands.register(shellCommands({ connection, navigation, dark: () => false }));
  act(() =>
    navigation.actions.selectSession({
      hostKey: DATA_AT.hostKey,
      sessionId: FIXTURE_SESSIONS.backfill.id,
    })
  );
  render(
    <>
      {shown.map((r) => (
        <Card key={hostApprovalKey(DATA_AT.hostKey, r)} request={r} />
      ))}
    </>
  );

  return commands;
};

const answered = () =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "RespondToApproval")
        ? [[command.requestId, command.decision] as const]
        : []
    );

test("⌘⇧A answers the card the user is in, with the scope it shows (F4)", async () => {
  const [first, second] = requests(2);

  if (first === undefined || second === undefined) throw new Error("two requests");
  const commands = mount([first, second]);

  setApprovalScope(hostApprovalKey(DATA_AT.hostKey, second), "server");
  act(() =>
    screen
      .get()
      .getByRole("button", { name: `Approve ${second.sessionId} ${second.id}` })
      .focus()
  );

  expect(commands.run("approval.approve")).toBe(true);
  await waitFor(() =>
    expect(answered()).toEqual([
      [second.id, Decisions.Allow({ remember: true, dataScope: "server" })],
    ])
  );
});

test("⌘⇧A answers the focused owner even when two cards share a request id", async () => {
  const [parent] = requests(1);

  if (parent === undefined) throw new Error("a parent request");

  const child = fixtureDataApproval(SessionId.make("child"), TurnId.make("child-turn"), undefined, {
    id: parent.id,
  });

  const commands = mount([parent, child]);

  setApprovalScope(hostApprovalKey(DATA_AT.hostKey, parent), "server");
  act(() =>
    screen
      .get()
      .getByRole("button", { name: `Approve ${child.sessionId} ${child.id}` })
      .focus()
  );
  commands.run("approval.approve");

  await waitFor(() =>
    expect(bridge.sent("dispatch").map(({ command }) => command)).toEqual([
      Commands.RespondToApproval({
        sessionId: child.sessionId,
        requestId: child.id,
        decision: Decisions.Allow({ remember: true, dataScope: "target" }),
      }),
    ])
  );
});

test("⌘⇧A answers the lowest card on screen, not the first pending (F4)", async () => {
  const [first, second] = requests(2);

  if (first === undefined || second === undefined) throw new Error("two requests");
  const commands = mount([first, second]);
  const sections = document.querySelectorAll("section");

  sections.forEach((section, i) => {
    section.getBoundingClientRect = () => new DOMRect(0, 100 + i * 300, 400, 200);
  });

  commands.run("approval.approve");
  await waitFor(() => expect(answered().map(([id]) => id)).toEqual([second.id]));
});

test.each(["approval.approve", "approval.deny"] as const)(
  "%s under Output's overlay shows the card first and answers only on the next press",
  async (command) => {
    const [first, second] = requests(2);

    if (first === undefined || second === undefined) throw new Error("two requests");
    const commands = mount([first, second]);
    const sections = [...document.querySelectorAll("section")];
    const conversation = sections[0]?.parentElement;

    if (conversation == null) throw new Error("no conversation");

    sections.forEach((section, i) => {
      section.getBoundingClientRect = () => new DOMRect(0, 100 + i * 300, 400, 200);
    });
    conversation.setAttribute("inert", "");
    // As the lane does: revealing a card closes the overlay.
    conversation.addEventListener(REVEAL_APPROVAL, () => conversation.removeAttribute("inert"));

    commands.run(command);
    await settle();
    expect(answered()).toEqual([]);
    expect(conversation.hasAttribute("inert")).toBe(false);

    commands.run(command);
    await waitFor(() => expect(answered().map(([id]) => id)).toEqual([second.id]));
  }
);

test("with several pending and none in view, ⌘⇧A answers none", async () => {
  const commands = mount(requests(2), []);

  expect(commands.enabled("approval.approve")).toBe(false);
  expect(commands.run("approval.approve")).toBe(false);
  await settle();
  expect(answered()).toEqual([]);
});

test("the only one pending is answered from anywhere, as its card would (default: this database)", async () => {
  const [only] = requests(1);

  if (only === undefined) throw new Error("one request");
  const commands = mount([only], []);

  commands.run("approval.approve");
  await waitFor(() =>
    expect(answered()).toEqual([
      [only.id, Decisions.Allow({ remember: true, dataScope: "target" })],
    ])
  );
});
