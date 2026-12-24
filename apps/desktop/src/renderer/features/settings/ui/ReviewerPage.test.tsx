import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, RequestOutput } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { DEFAULT_POLICY, SOL } from "../model/reviewer.ts";
import { ReviewerPage } from "./ReviewerPage.tsx";

let fake: FakeBridge;

beforeEach(() => {
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const host = (key: string, label: string, state: HostView["status"]["state"]): HostView => {
  const base = hostView(key, state);

  return {
    ...base,
    label,
    status: { ...base.status, capabilities: ["review.reviewer-settings"] },
  };
};

type Answer = RequestOutput<"review.reviewerSettings">;

const answer = (walkthrough: boolean): Answer => ({
  settings: {
    default: null,
    workspaces: { dotfiles: SOL },
    ...DEFAULT_POLICY,
    walkthrough: { enabled: walkthrough, harness: null, model: null, effort: null },
  },
  resolved: { choice: null, source: "auto", note: "Rules only" },
});

const renderPage = async (hosts: ReadonlyArray<HostView>) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts,
    hostModels: { mac: hostModel([{ id: "dotfiles" }]) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <ReviewerPage />
      </TooltipProvider>
    </AppProvider>
  );

  await act(async () => undefined);

  return within(screen.getByTestId("reviewer-card"));
};

const mount = async (walkthrough = true) => {
  fake.answerOk("review.reviewerSettings", answer(walkthrough));

  return renderPage([
    host("mac", "Vega Studio", "connected"),
    host("pi", "Raspberry Pi 4", "offline"),
  ]);
};

test("automatic is drawn as its chain, ending in rules only", async () => {
  const card = await mount();

  expect(card.getByTestId("reviewer-title").textContent).toBe("Picks a reviewer automatically");
  expect(
    within(card.getByRole("list", { name: "Automatic picks" }))
      .getAllByRole("listitem")
      .map((item) => item.textContent)
  ).toEqual(["Claude Code · Opus 5.5 high", "Codex · GPT-6.1-Sol", "Rules only"]);
});

test("an offline host dims and says Offline", async () => {
  const card = await mount();
  const pi = card.getAllByTestId("reviewer-host").find((r) => r.dataset["host"] === "pi");

  expect(pi?.textContent).toContain("Offline");
  expect(
    pi
      ?.querySelector("[data-slot=settings-host-row]")
      ?.classList.contains("opacity-(--opacity-dimmed)")
  ).toBe(true);
  expect(fake.sent("review.reviewerSettings")).toEqual([{ hostKey: "mac", workspaceId: null }]);
});

test("the walkthrough row shows only while walkthroughs are written", async () => {
  const on = await mount(true);

  expect(on.getByTestId("walkthrough-model").textContent).toContain(
    "Uses the reviewer's harness, model and effort"
  );
  cleanup();

  const off = await mount(false);

  expect(off.queryByTestId("walkthrough-model")).toBeNull();
});

test("Edit overrides opens the workspace reviewers, and × clears one on its host", async () => {
  const card = await mount();

  expect(card.getByText("1 workspace overrides the reviewer")).not.toBeNull();
  expect(card.queryByTestId("override")).toBeNull();

  act(() => {
    fireEvent.click(card.getByRole("button", { name: "Edit overrides" }));
  });
  await act(async () =>
    fireEvent.click(card.getByRole("button", { name: "Remove the override for dotfiles" }))
  );

  const [sent] = fake.sent("review.setReviewerSettings");

  expect(sent?.hostKey).toBe("mac");
  expect(sent?.settings.workspaces).toEqual({});
});

const DAYBREAK = { harness: "codex", model: "gpt-6-sol", effort: "high", daybreak: true } as const;

/** Each fake Daemon's settings, by Host key. */
interface Stored {
  [hostKey: string]: Answer["settings"];
}

/** Vega Studio takes Daybreak in saved picks; attic-rpi, listed first, runs an older Daemon. */
const mountMixed = async () => {
  const older = host("attic", "attic-rpi", "connected");
  const base = host("studio", "Vega Studio", "connected");

  const stored: Stored = {
    attic: { default: SOL, workspaces: { api: SOL }, ...DEFAULT_POLICY },
    studio: { default: DAYBREAK, workspaces: {}, ...DEFAULT_POLICY },
  };

  fake.answer("review.reviewerSettings", ({ hostKey }) => ({
    ok: true,
    value: {
      settings: stored[hostKey] ?? answer(true).settings,
      resolved: { choice: null, source: "auto", note: "Rules only" },
    },
  }));
  fake.answer("review.setReviewerSettings", ({ hostKey, settings }) => {
    stored[hostKey] = settings;

    return { ok: true, value: null };
  });

  const card = await renderPage([
    older,
    {
      ...base,
      status: {
        ...base.status,
        capabilities: [...base.status.capabilities, "session.daybreak-choices"],
      },
    },
  ]);

  return { card, stored };
};

const choose = async (combobox: HTMLElement, option: string) => {
  act(() => void fireEvent.keyDown(combobox, { key: "ArrowDown" }));
  const item = screen.getByRole("option", { name: option });

  await act(async () => fireEvent.click(item));
};

test("a Daybreak pick stays off an older Host, which keeps its reviewer and is named", async () => {
  const { card } = await mountMixed();

  expect(card.getByTestId("reviewer-title").textContent).toContain("GPT-6-Sol");
  expect(card.getByTestId("left-out").textContent).toBe(
    "The daemon on attic-rpi can't review with Daybreak yet, so it keeps the reviewer it has."
  );
  expect(card.queryByText(/Your hosts have different reviewers/)).toBeNull();

  // The effort changes, Daybreak stays: only the Host that takes it is written.
  await choose(card.getAllByRole("combobox", { name: "Effort" })[0]!, "Default");
  expect(fake.sent("review.setReviewerSettings").map((w) => w.hostKey)).toEqual(["studio"]);

  // Without Daybreak the pick goes to both.
  await choose(card.getAllByRole("combobox", { name: "Daybreak" })[0]!, "Off");
  expect(
    fake
      .sent("review.setReviewerSettings")
      .slice(1)
      .map((w) => w.hostKey)
      .toSorted()
  ).toEqual(["attic", "studio"]);
  expect(card.queryByTestId("left-out")).toBeNull();
});

test("the walkthrough's switch still reaches an older Host, without the Daybreak pick", async () => {
  const { stored } = await mountMixed();

  await choose(
    screen.getByRole("combobox", { name: "Walkthrough model" }),
    "Its own harness and model"
  );
  expect(stored["studio"]?.walkthrough).toMatchObject({ model: "gpt-6-sol", daybreak: true });
  expect(stored["attic"]?.walkthrough?.harness ?? null).toBeNull();
  expect(stored["attic"]?.default).toEqual(SOL);
});
