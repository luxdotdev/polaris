import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import type { ReviewDiff } from "../data/useReviewDiff.ts";
import { revealInDiff, reveals } from "../model/reveal.ts";
import type { ReviewSchema } from "../schema/section.ts";
import { openSchemaDiff, schemaPaneStore } from "../schema/store.ts";
import { openTracesCompare, tracesPaneStore } from "../traces/store.ts";
import { type Placeholder, ReviewBody, type ReviewBodyProps } from "./ReviewBody.tsx";

const pull: OpenPull = { repo: { owner: "acme", name: "atlas" }, number: 9001, pullId: "PR_9001" };

const KEY = "pull:acme/atlas#9001";

/** A diff that read and has no files. */
const EMPTY: ReviewDiff = {
  kind: "ready",
  source: { hostKey: "local", cwd: "/code/atlas", sections: [], key: "k" },
  others: null,
  sections: [],
  scale: "full",
  parsed: new Map(),
  bytes: new Map(),
  size: 0,
  complete: true,
};

const schemaOf = (status: ReviewSchema["status"]): ReviewSchema => ({
  sources: [],
  status,
  scope: "Across this session",
  turn: undefined,
  turnNumber: () => undefined,
  pruned: null,
  onOpenTable: () => undefined,
});

type Shown = Partial<Pick<ReviewBodyProps, "diff" | "placeholder" | "schema" | "header">>;

const body = (props: Shown) => (
  <ReviewBody
    subjectKey={KEY}
    slotProps={{ subject: { kind: "pull", pull }, checkout: null }}
    diff={props.diff ?? { kind: "loading" }}
    pullViewed={null}
    placeholder={props.placeholder ?? null}
    session={null}
    shownTurn={null}
    mergeBase={null}
    place={null}
    header={props.header ?? null}
    schema={props.schema ?? null}
    traces={null}
  />
);

const mount = (props: Shown = {}) => {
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

  return render(body(props), { wrapper });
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
  schemaPaneStore.setState({ open: {}, link: null });
  tracesPaneStore.setState({ open: new Set() });
});

const waiting = () => screen.getByTestId("review-waiting").textContent;

const NO_TURNS: Placeholder = {
  title: "No turns yet",
  fact: "This session hasn’t changed anything to review",
};

test("with no diff to read yet it doesn't say the diff is being read, nor speak of an agent session on a pull request", () => {
  mount({ diff: { kind: "idle" } });

  expect(waiting()).toBe("Waiting for the review checkout…");
});

test("what the user has open in the header stays when the diff finishes loading (ENG-1774)", () => {
  const header = <input aria-label="Commit title" />;
  const view = mount({ header });

  fireEvent.change(screen.getByLabelText("Commit title"), { target: { value: "Retry webhooks" } });
  view.rerender(body({ header, diff: EMPTY }));

  expect(waiting()).toContain("No changes");
  expect(screen.getByLabelText<HTMLInputElement>("Commit title").value).toBe("Retry webhooks");
});

test("a read failure shows even when the parent has a sentence of its own", () => {
  mount({
    diff: { kind: "failed", error: { code: "NotFound", message: "No checkpoint" } },
    placeholder: NO_TURNS,
  });

  expect(waiting()).toContain("Couldn’t read the diff");
  expect(waiting()).toContain("No checkpoint");
});

test("the parent's sentence stands in for a ready diff's own empty state", () => {
  mount({ diff: EMPTY, placeholder: NO_TURNS });

  expect(waiting()).toContain("No turns yet");
  expect(waiting()).not.toContain("No changes");
});

test("a Schema Diff open while the new pick's answer is read holds the pane, not the diff", () => {
  openSchemaDiff(KEY, "src-1");
  mount({ diff: EMPTY, schema: schemaOf({ kind: "reading" }) });

  expect(waiting()).toBe("Reading the schema diff…");
  expect(schemaPaneStore.getState().open[KEY]).toBe("src-1");
});

test("a Schema Diff whose source the answer no longer has closes, so it never jumps back", () => {
  openSchemaDiff(KEY, "src-1");
  mount({ diff: EMPTY, schema: schemaOf({ kind: "ready" }) });

  expect(waiting()).toContain("No changes");
  expect(schemaPaneStore.getState().open[KEY]).toBeUndefined();
});

test("a failed Schema Diff says so in the pane instead of falling back to the diff", () => {
  openSchemaDiff(KEY, "src-1");
  mount({ diff: EMPTY, schema: schemaOf({ kind: "failed", message: "The source is away" }) });

  expect(waiting()).toContain("Couldn’t read the schema diff");
  expect(waiting()).toContain("The source is away");
});

test("Route timings open with nothing to show close", () => {
  openTracesCompare(KEY);
  mount({ diff: EMPTY });

  expect(tracesPaneStore.getState().open.has(KEY)).toBe(false);
});

test("closing the Review closes what stood in for the diff: it opens again on the diff", () => {
  openTracesCompare(KEY);
  const view = mount({ diff: { kind: "loading" } });

  view.unmount();
  expect(tracesPaneStore.getState().open.has(KEY)).toBe(false);

  openSchemaDiff(KEY, "src-1");
  mount({ diff: { kind: "loading" } }).unmount();
  expect(schemaPaneStore.getState().open[KEY]).toBeUndefined();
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
