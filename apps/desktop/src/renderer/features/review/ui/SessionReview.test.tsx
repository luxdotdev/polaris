import "../../../test/dom.testing.ts";
import { TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import {
  type AppState,
  type AppStore,
  type Connection,
  initialState,
  sessionKey,
} from "../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { SESSION, sessionModel } from "../preview/fixtures.ts";
import type { SessionSubject } from "../../../routes/review.ts";
import { SessionReview } from "./SessionReview.tsx";

let app: AppStore;

const KEY = sessionKey("local", SESSION.id);

const mount = (turnId?: string) => {
  const connection: Connection = {
    store: app,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const value = {
    connection,
    navigation: createNavigation({ app, storage: null }),
    commands: createCommandRegistry({ platform: "mac" }),
  };

  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <AppProvider value={value}>
      <TooltipProvider>{children}</TooltipProvider>
    </AppProvider>
  );

  const base: SessionSubject = { kind: "session", hostKey: "local", sessionId: SESSION.id };
  const subject = turnId === undefined ? base : { ...base, turnId: TurnId.make(turnId) };

  return render(<SessionReview subject={subject} />, { wrapper });
};

/** Turns 21–23 are pending until `through`'s index is accepted. */
const accept = (through: number) =>
  act(() =>
    app.setState((s) => {
      const model = s.sessions[KEY] ?? sessionModel();

      return {
        sessions: {
          ...s.sessions,
          [KEY]: {
            ...model,
            session:
              model.session === null ? null : { ...model.session, acceptedThroughIndex: through },
          },
        },
      };
    })
  );

const checked = () =>
  within(screen.getByTestId("turn-picker"))
    .getAllByRole("radio")
    .filter((r) => r.getAttribute("aria-checked") === "true")
    .map((r) => r.textContent);

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
  bridge.refuse("git.diff", { code: "NotFound", message: "No checkpoint" });
  app = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    sessions: { [KEY]: sessionModel() },
  }));
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("a picked Turn that gets accepted stays checked in the picker, so the Review can widen", () => {
  // The fixture's Turns 21–23 are numbered 22–24 in Review.
  mount("t22");
  expect(checked()).toEqual(["23"]);

  // 21 and 22 accepted: one Turn pending, the Review still narrowed to 22.
  accept(22);
  expect(checked()).toEqual(["23"]);

  act(() => within(screen.getByTestId("turn-picker")).getByRole("radio", { name: /All/ }).click());
  expect(screen.queryByTestId("turn-picker")).toBeNull();
});

test("a picked Turn the session doesn't have shows every pending Turn, checked as All", () => {
  mount("t-gone");
  expect(checked()).toEqual(["All 3 turns"]);
});
