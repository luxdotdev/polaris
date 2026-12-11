/** 07-6: every Constellation card's actions do something, and each sends once per press. */
import "../../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../../app/slots.tsx";
import { ConstellationQuestion, LEAD_QUESTION_ATTEMPT_ID, OpenQuestion } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../../bridge.ts";
import { type FakeBridge, installFakeBridge } from "../../../test/bridge.testing.ts";
import { C1, HOSTS, MODELS } from "../../sessions/preview/fixtures.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import {
  buildConstellationInbox,
  type ConstellationGroup,
  type ConstellationItem,
} from "../model/constellation.ts";
import { cardActions } from "../cardActions.ts";
import { ConstellationGroups } from "./ConstellationGroups.tsx";

let bridge: FakeBridge;

beforeEach(() => {
  bridge = installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  cardActions.clear();
});

const page = () => within(document.body);

const show = (groups: ReadonlyArray<ConstellationGroup>) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS,
    hostModels: MODELS,
  }));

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
      <TooltipProvider>
        <ConstellationGroups groups={groups} now={Date.now()} />
      </TooltipProvider>
    </AppProvider>
  );
};

const c1 = () => {
  const group = buildConstellationInbox({ hosts: HOSTS, models: MODELS, views: { local: [C1] } })
    .groups[0];

  if (group === undefined) throw new Error("C1 has no Needs You group");

  return group;
};

/** C1's unclaimed worker (B5), recast as `kind` on a Host this Client doesn't know. */
const hostless = (kind: ConstellationItem["kind"]): ConstellationGroup => {
  const group = c1();
  const worker = group.items.find((i) => i.kind === "unclaimed");

  if (worker === undefined) throw new Error("C1 has no unclaimed worker");

  return { ...group, items: [{ ...worker, key: `${worker.key}-${kind}`, kind, hostKey: null }] };
};

test.each(["claim", "stalled", "worker-approval"] as const)(
  "a %s card on an unknown Host offers only what it can do: opening the lead",
  (kind) => {
    show([hostless(kind)]);

    expect(page().getAllByTestId("constellation-card")).toHaveLength(1);
    expect(page().queryByRole("button", { name: /^(Review|Start|Approve)/ })).toBeNull();
    expect(page().getByRole("button", { name: "Open B5" })).not.toBeNull();
  }
);

test("Send and ⌘↵ pressed again before the lead's Host answers send the answer once", async () => {
  // The Host never answers: the first answer stays in flight.
  bridge.answer("constellation.answer", () => new Promise(() => undefined));

  const question = new OpenQuestion({
    attemptId: LEAD_QUESTION_ATTEMPT_ID,
    question: new ConstellationQuestion({
      id: "q1",
      to: "user",
      text: "CSV or JSON?",
      blocking: true,
    }),
    askedAt: "2026-10-01T12:00:00Z",
    routedTo: "user",
  });

  const view = { ...C1, constellation: { ...C1.constellation, openQuestions: [question] } };

  const { groups } = buildConstellationInbox({
    hosts: HOSTS,
    models: MODELS,
    views: { local: [view] },
  });

  show(groups);
  fireEvent.click(page().getByRole("button", { name: "Answer" }));
  const field = page().getByLabelText(/answer the lead/i);

  fireEvent.change(field, { target: { value: "CSV" } });
  fireEvent.click(page().getByRole("button", { name: /send to the lead/i }));
  fireEvent.click(page().getByRole("button", { name: /send to the lead/i }));
  fireEvent.keyDown(field, { key: "Enter", metaKey: true });
  await act(async () => undefined);

  expect(bridge.sent("constellation.answer")).toHaveLength(1);
});
