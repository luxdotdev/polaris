/** Which card an Approval shows in the conversation (12-2), and that every card can be answered. */
import "../../../test/dom.testing.ts";
import "../../../app/slots.tsx";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ApprovalDecision, ApprovalRequest } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Predicate } from "effect";
import { createStore } from "zustand/vanilla";
import { Decisions } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import type { AppState, Connection } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { APP_TARGET, fixtureWrite } from "../../data/preview/writeFixtures.ts";
import { fixtureOriginApproval, STAGING_POST } from "../../requests/preview/approvalFixtures.ts";
import { fixtureAppState, HOST } from "../../traces/preview/appState.ts";
import { FIXTURE_CHECKOUT, FIXTURE_SESSION } from "../../traces/preview/fixtures.ts";
import { approvalCardOf } from "./approvalCard.ts";
import { ConversationRow, type RowContext } from "./rows.tsx";

beforeEach(() => {
  installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

type Draft = { -readonly [K in keyof ApprovalRequest]: ApprovalRequest[K] };

const commandRequest = (): Draft => {
  const { origin: _origin, ...request } = fixtureOriginApproval(FIXTURE_SESSION, "r-run-tests");

  return { ...request, kind: "command", title: "Run the tests", detail: "bun test" };
};

const shown = (request: ApprovalRequest, harness: RowContext["harness"]) => {
  const responded: Array<ApprovalDecision> = [];
  const store = createStore<AppState>(() => fixtureAppState());

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const ctx: Pick<RowContext, "harness" | "diff" | "where" | "onRespond"> = {
    harness,
    diff: { hostKey: HOST, cwd: FIXTURE_CHECKOUT.checkout, sessionId: FIXTURE_SESSION },
    where: "Vega Studio · polaris",
    onRespond: (_request, decision) => {
      responded.push(decision);

      return Promise.resolve(true);
    },
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <ConversationRow
        row={{ kind: "approval", key: request.id, request, settled: null, wrote: null }}
        // SAFETY: an approval row reads only `harness`, `diff`, `where` and `onRespond`.
        ctx={ctx as RowContext}
      />
    </AppProvider>
  );

  return responded;
};

test("a command Approval whose Harness isn't known yet can still be answered from its card", () => {
  const responded = shown(commandRequest(), null);

  expect(screen.getByTestId("approval").textContent).toContain("bun test");
  fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(responded).toEqual([
    Decisions.Allow({ remember: false }),
    Decisions.Deny({ reason: null }),
  ]);
});

test.each<[string, Partial<Draft>, string, string | null]>([
  [
    "its exact command, not the agent's reason",
    { title: "git push", detail: "Publish the branch", commandText: "git push", textExact: true },
    "git push",
    null,
  ],
  [
    "that part of the command is hidden",
    { commandText: "echo [secret]", textExact: false },
    "echo [secret]",
    "Part of this command is hidden because it holds a secret.",
  ],
  [
    "that the sandbox is off",
    { detail: "Runs with the sandbox off.\n\nmake deploy", commandText: "make deploy" },
    "make deploy",
    "Runs with the sandbox off.",
  ],
  [
    "that its Harness didn't give the command",
    { detail: "Type into the running command", textExact: true },
    "Type into the running command",
    "The agent didn't say exactly what it runs.",
  ],
])(
  "a command Approval's own card shows %s and still takes an answer",
  (_, change, command, note) => {
    const responded = shown({ ...commandRequest(), ...change }, "codex");
    const card = screen.getByTestId("approval");

    expect(card.querySelector("[data-slot=code-well]")?.textContent).toBe(command);
    expect(card.querySelector("[data-slot=approval-note]")?.textContent ?? null).toBe(note);
    fireEvent.click(screen.getByRole("button", { name: /Approve/ }));
    expect(responded).toEqual([Decisions.Allow({ remember: false })]);
  }
);

test("a command's note isn't repeated as its card's title (V-561)", () => {
  shown(
    {
      ...commandRequest(),
      title: "make deploy",
      detail: "Runs in /tmp/other.\n\nPublish the site",
      commandText: "make deploy",
    },
    "codex"
  );

  expect(screen.getByText("Publish the site")).toBeDefined();
  expect(screen.getAllByText(/Runs in/)).toHaveLength(1);
});

const KINDS = [
  "command",
  "file-change",
  "tool",
  "question",
  "secret",
  "app",
  "headed-input",
  "grant",
  "computer-use",
] as const;

const TOOL_KINDS = new Set<string>(["command", "file-change", "tool"]);

interface Payloads {
  readonly kind: (typeof KINDS)[number];
  readonly dataWrite: boolean;
  readonly dataSource: boolean;
  readonly origin: boolean;
  readonly grant: boolean;
  readonly profile: boolean;
}

const requestFor = (input: Payloads): ApprovalRequest => {
  const request: Draft = { ...commandRequest(), kind: input.kind };

  if (input.dataWrite) request.dataWrite = fixtureWrite();

  if (input.dataSource) request.dataSource = APP_TARGET;

  if (input.origin) request.origin = STAGING_POST;

  if (input.grant)
    request.grant = {
      kind: "schedule",
      action: "schedule",
      targetSessionId: null,
      rememberable: true,
    };

  if (input.profile)
    request.profileAttach = { pid: 4242, command: "node server.js", runtime: "node", seconds: 5 };

  return request;
};

test("each card shows exactly when its kind, and its payload on a kind that carries it, says so", () => {
  forEveryCombination(
    {
      kind: KINDS,
      dataWrite: [false, true],
      dataSource: [false, true],
      origin: [false, true],
      grant: [false, true],
      profile: [false, true],
    },
    (input) => {
      const request = requestFor(input);
      const view = approvalCardOf(request);
      const onTool = TOOL_KINDS.has(input.kind);
      const write = onTool && input.dataWrite;
      const source = input.kind === "tool" && input.dataSource && !write;
      const origin = onTool && input.origin && !write && !source;
      const grant = input.kind === "grant";

      expect(Predicate.isTagged(view, "Secret")).toBe(input.kind === "secret");
      expect(Predicate.isTagged(view, "ComputerUse")).toBe(input.kind === "computer-use");
      expect(Predicate.isTagged(view, "Question")).toBe(input.kind === "question");
      expect(Predicate.isTagged(view, "App")).toBe(
        input.kind === "app" || input.kind === "headed-input"
      );
      expect(Predicate.isTagged(view, "Grant")).toBe(grant && input.grant);
      expect(Predicate.isTagged(view, "DataWrite")).toBe(write);
      expect(Predicate.isTagged(view, "DataSource")).toBe(source);
      expect(Predicate.isTagged(view, "Origin")).toBe(origin);
      expect(Predicate.isTagged(view, "Command")).toBe(
        (onTool && !write && !source && !origin) || (grant && !input.grant)
      );

      if (Predicate.isTagged(view, "Command"))
        expect(view.wants.includes("profile")).toBe(input.profile);

      if (Predicate.isTagged(view, "DataWrite"))
        expect<unknown>(view.write).toBe(request.dataWrite);

      if (Predicate.isTagged(view, "Origin")) expect<unknown>(view.origin).toBe(request.origin);
    }
  );
});
