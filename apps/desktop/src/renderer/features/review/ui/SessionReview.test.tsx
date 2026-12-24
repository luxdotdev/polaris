import "../../../test/dom.testing.ts";
import { TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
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
import { reveals } from "../model/reveal.ts";
import { revealInReview, subjectKey } from "../surface.ts";
import { SessionReview } from "./SessionReview.tsx";

let app: AppStore;

const KEY = sessionKey("local", SESSION.id);

const subjectAt = (turnId?: string): SessionSubject => {
  const base = { kind: "session", hostKey: "local", sessionId: SESSION.id } as const;

  return turnId === undefined ? base : { ...base, turnId: TurnId.make(turnId) };
};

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

  return render(<SessionReview subject={subjectAt(turnId)} />, { wrapper });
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
  reveals.clear();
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

describe("a file picked in Mission Control while its session's Review is open (ENG-1370)", () => {
  const PATCH = new TextEncoder().encode(
    "diff --git a/src/a.ts b/src/a.ts\nindex 1..2 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n"
  );

  const REVIEW = subjectKey(subjectAt());

  const reveal = () => reveals.get(REVIEW);

  /** Review open on every Turn, all changing the file; then its Turn 22 picked, its diff held back. */
  const pickWhileOpen = async () => {
    const { promise: read, resolve: answer } = Promise.withResolvers<void>();
    let holding = false;

    bridge.answer("git.diff", async () => {
      if (holding) await read;

      return { ok: true, value: { bytes: PATCH, files: 1, fileIndex: [] } };
    });

    const view = mount();

    await waitFor(() => expect(screen.getByTestId("review-diff").dataset.complete).toBe(""));
    holding = true;
    act(() => {
      view.rerender(<SessionReview subject={subjectAt("t22")} />);
      revealInReview(REVIEW, {
        path: "src/a.ts",
        line: 1,
        side: "new",
        turnId: TurnId.make("t22"),
      });
    });

    return answer;
  };

  test("the old diff, which holds the same path, leaves the reveal for the Turn's own", async () => {
    const answer = await pickWhileOpen();

    expect(checked()).toEqual(["23"]);
    expect(screen.getByTestId("review-diff").dataset.files).toBe("3");
    expect(reveal().value).toBe("asked");

    answer();
    await waitFor(() => expect(reveal().value).toBe("idle"));
    expect(screen.getByTestId("review-diff").dataset.files).toBe("1");
  });

  test("picking another Turn before it loads drops the reveal, so it never scrolls later", async () => {
    const answer = await pickWhileOpen();

    act(() =>
      within(screen.getByTestId("turn-picker")).getByRole("radio", { name: /All/ }).click()
    );
    expect(reveal().value).toBe("idle");
    answer();
  });

  test("a Turn already on screen reveals its file at once", async () => {
    const answer = await pickWhileOpen();

    answer();
    await waitFor(() => expect(reveal().value).toBe("idle"));
    act(() => {
      const turnId = TurnId.make("t22");

      revealInReview(REVIEW, { path: "src/a.ts", line: 1, side: "new", turnId });
    });
    expect(reveal().value).toBe("idle");
  });
});
