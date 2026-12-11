import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import type { OpenPull } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { revealInDiff, reveals } from "../model/reveal.ts";
import { ReviewBody } from "./ReviewBody.tsx";

const pull: OpenPull = { repo: { owner: "acme", name: "atlas" }, number: 9001, pullId: "PR_9001" };

const KEY = "pull:acme/atlas#9001";

const mount = () => {
  const app = createStore<AppState>(() => initialState);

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

  return render(
    <ReviewBody
      subjectKey={KEY}
      slotProps={{ subject: { kind: "pull", pull }, checkout: null }}
      diff={{ kind: "loading" }}
      pullViewed={null}
      placeholder={null}
      session={null}
      mergeBase={null}
      place={null}
      header={null}
      schema={null}
      traces={null}
    />,
    { wrapper }
  );
};

beforeEach(() => {
  const bridge = installFakeBridge();

  // An unanswered request is ok with null, which no pull request store can hold.
  bridge.refuse("github.pull.detail", { code: "GitHubError", message: "not now" });
  bridge.refuse("github.pull.actions", { code: "GitHubError", message: "not now" });
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  reveals.clear();
});

test("a reveal asked while the diff loads is kept for it, and shows Changes", () => {
  const view = mount();

  act(() => revealInDiff("src/serve.ts", 4));

  expect(reveals.get(KEY).matches("asked")).toBe(true);
  expect(reveals.get(KEY).context.request).toMatchObject({ path: "src/serve.ts", line: 4 });
  expect(screen.getByTestId("review-centre").dataset.tab).toBe("changes");

  // Closing the Review drops it.
  view.unmount();
  expect(reveals.get(KEY).matches("idle")).toBe(true);
});
