import "../../../test/dom.testing.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { CommandId, TurnId } from "@polaris/protocol";
import { cleanup, render, waitFor } from "@testing-library/react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { queuedOutgoing, steerOutgoing } from "../model/outbox.ts";
import type { Recallable } from "../model/recall.ts";
import { OutgoingMessage, Steered } from "./outgoing.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

let hosts = 0;

const mount = (
  text: string,
  held?: { readonly recall: Recallable | null; readonly id: string; readonly steer?: boolean }
) => {
  // The list is asked for once per Host: a fresh one each time.
  const hostKey = `host-sent-${++hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.commands", {
    harness: "claude",
    cwd: "/repo",
    fetchedAt: "2026-11-10T00:00:00.000Z",
    commands: [
      {
        name: "simplify",
        sigil: "/",
        description: "Simplify it",
        argumentHint: null,
        kind: "skill",
        source: "user",
        plugin: null,
        run: "text",
        action: null,
        template: null,
      },
    ],
  });
  const view = hostView(hostKey);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities: ["harness.commands"] } }],
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  const screen = render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      {held === undefined ? (
        <Steered text={text} where={{ hostKey, harness: "claude", cwd: "/repo" }} />
      ) : (
        <OutgoingMessage
          entry={{
            ...(held.steer === true
              ? { ...steerOutgoing([], "t0", text), status: "sent" as const }
              : queuedOutgoing(text, [])),
            id: held.id,
          }}
          where={{ hostKey, harness: "claude", cwd: "/repo" }}
          canSteer
          onRetry={() => undefined}
          onEdit={() => undefined}
          held={held.recall}
        />
      )}
    </AppProvider>
  );

  return { screen, bridge };
};

const chips = (screen: ReturnType<typeof render>) =>
  screen.queryAllByTestId("sent-chip").map((c) => [c.dataset["kind"], c.textContent]);

test("a sent message keeps its Skill and file chips, and copies as the text it sent", async () => {
  const { screen, bridge } = mount("/simplify @src/app.ts please");

  await waitFor(() =>
    expect(chips(screen)).toEqual([
      ["skill", "/simplify"],
      ["file", "@src/app.ts"],
    ])
  );
  expect(screen.getByTestId("steered").querySelector("p")?.textContent).toBe(
    "/simplify @src/app.ts please"
  );
  expect(bridge.sent("harness.commands")).toHaveLength(1);
});

test("a message that names no command never asks the Host for the list", () => {
  const { screen, bridge } = mount("look at @src/app.ts");

  expect(chips(screen)).toEqual([["file", "@src/app.ts"]]);
  expect(bridge.methods()).not.toContain("harness.commands");
});

describe("a queued follow-up's bubble while ↑ holds a message (ENG-1134)", () => {
  const status = (screen: ReturnType<typeof render>) => ({
    status: screen.getByTestId("outgoing-status").textContent,
    cancel: screen.queryByRole("button", { name: "Cancel" }) !== null,
  });

  test("the held follow-up says it's in the composer, with no Cancel", () => {
    const { screen } = mount("tidy up", {
      id: "o-1",
      recall: { kind: "outbox", id: "o-1", text: "tidy up" },
    });

    expect(status(screen)).toEqual({ status: "Editing in the composer", cancel: false });
  });

  test.each<[string, Recallable | null]>([
    ["nothing is held", null],
    ["another follow-up is held", { kind: "outbox", id: "o-2", text: "other" }],
    [
      "a shared queue's Turn with the same id is held",
      { kind: "queued-turn", id: TurnId.make("o-1"), text: "x" },
    ],
  ])("a follow-up stays queued when %s", (_, recall) => {
    const { screen } = mount("tidy up", { id: "o-1", recall });

    expect(status(screen)).toEqual({ status: "Queued for after this turn", cancel: true });
  });
});

describe("a steer's bubble while ↑ takes it back (ENG-1136)", () => {
  const steer = (answer: "asking" | "taken-in") =>
    ({
      kind: "steer",
      id: "s-1",
      text: "use tabs",
      commandId: CommandId.make("cmd-1"),
      answer,
    }) as const;

  test.each([
    ["while the Host answers, it says it's being taken back", steer("asking"), "Taking back…"],
    ["taken in, it's steering again until it lands", steer("taken-in"), "Steering…"],
    ["nothing held, it's steering", null, "Steering…"],
  ])("%s", (_, recall, label) => {
    const { screen } = mount("use tabs", { id: "s-1", recall, steer: true });

    expect(screen.getByTestId("outgoing-status").textContent).toBe(label);
  });
});
