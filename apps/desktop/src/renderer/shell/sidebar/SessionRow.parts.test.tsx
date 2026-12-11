import "../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../app/slots.tsx";
import type { SessionState } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostModel, hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import type { SessionEntry } from "../../store/hostModel.ts";
import { approval } from "../../store/fixtures.testing.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { AppProvider } from "../hooks.ts";
import { CompactSessionRow, SessionRow } from "./SessionRow.tsx";

// Bound at call time: a top-level `screen` binds before dom.testing.ts gives a document.
const screen = { get: () => within(document.body) };

beforeEach(() => {
  installFakeBridge();
});

afterEach(cleanup);

const entryOf = (state: SessionState, asks: boolean, watchTurn = false): SessionEntry => {
  const found = [...hostModel([{ id: "w", sessions: [{ id: "s", state }] }]).sessions.values()][0];

  if (found === undefined) throw new Error("fixture has no session");

  return { ...found, pendingApprovals: asks ? [approval] : [], watchTurn };
};

const mount = (row: React.ReactNode) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts: [hostView("local")] }));

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>{row}</TooltipProvider>
    </AppProvider>
  );

  return screen.get().getByText("s").closest("[data-session-row]");
};

describe("a session row's parts agree (16-4)", () => {
  test("a dismissed session that asks for approval reads calm in its line too", () => {
    const row = mount(
      <SessionRow hostKey="local" entry={entryOf("idle", true)} now={0} dismissed />
    );

    expect(row?.getAttribute("data-state")).toBe("idle");
    expect(row?.textContent).not.toContain("Wants to");
  });

  test("a dismissed Failed session's line doesn't say it failed while its tile says idle", () => {
    const row = mount(
      <SessionRow hostKey="local" entry={entryOf("failed", false)} now={0} dismissed />
    );

    expect(row?.getAttribute("data-state")).toBe("idle");
    expect(row?.textContent).not.toContain("Failed");
  });

  test("a compact row honours a dismissal as the full row and the machine tab do", () => {
    const row = mount(
      <CompactSessionRow
        hostKey="local"
        entry={entryOf("idle", true)}
        now={0}
        meta="2m"
        dismissed
      />
    );

    expect(row?.getAttribute("data-state")).toBe("idle");
    expect(row?.className).not.toContain("needs-you");
  });
});
