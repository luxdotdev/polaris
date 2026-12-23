import "../../../test/dom.testing.ts";
import type { DaybreakAccess } from "@polaris/protocol";
import { Predicate } from "effect";
import { dismissToast, Toaster } from "@polaris/ui";
import { act, cleanup, renderHook, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { emptySessionModel } from "../../../store/sessionModel.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { useModelChange } from "./useModelChange.ts";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  dismissToast();
  standInBridge(null);
});

const SOL = {
  id: "gpt-6.1-sol",
  name: "GPT-6.1-Sol",
  description: null,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  isDefault: true,
  security: false,
  gate: null,
};

const DAYBREAK = {
  ...SOL,
  id: "gpt-daybreak-blue-latest",
  name: "Daybreak Blue",
  isDefault: false,
  security: true,
  gate: "daybreak" as const,
};

let hosts = 0;

/** An idle Codex session on `model`, on a Host that can switch Models and set the tier. */
const mount = async (
  model: string,
  daybreak: DaybreakAccess,
  listsDaybreak: boolean,
  /** The session runs with Daybreak on a Model that reports it (ADR 0147). */
  onDaybreak = false
) => {
  hosts += 1;
  const hostKey = `change-${hosts}`;
  const bridge = installFakeBridge();

  bridge.answerOk("harness.models", {
    harness: "codex",
    models: onDaybreak
      ? [
          {
            ...SOL,
            id: model,
            daybreak: daybreak === "granted" ? "available" : "enrollmentRequired",
          },
        ]
      : listsDaybreak
        ? [SOL, DAYBREAK]
        : [SOL],
    switchesModel: true,
    backgroundsCommands: false,
    stopsSubagents: false,
    runsShellCommands: false,
    steersAttachments: false,
    access: { daybreak, cvp: "unknown" },
    fetchedAt: "2026-12-04T00:00:00.000Z",
  });

  const view = hostView(hostKey);
  const host = hostModel([{ id: "w1", sessions: [{ id: "s1", state: "idle" }] }]);
  const listed = [...host.sessions.values()][0]?.session;

  if (listed === undefined) throw new Error("the fixture has a session");
  const session = { ...listed, harness: "codex", model, effort: "high", daybreak: onDaybreak };

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [
      {
        ...view,
        status: { ...view.status, capabilities: ["session.set-model", "session.service-tier"] },
      },
    ],
    hostModels: { [hostKey]: host },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <Toaster />
      {children}
    </AppProvider>
  );

  const hook = renderHook(
    () =>
      useModelChange({
        hostKey,
        session,
        model: { ...emptySessionModel, session, synchronized: true },
      }),
    { wrapper }
  );

  // Let the Models listing answer.
  await act(async () => {
    await drained();
  });

  return { hook, bridge };
};

const setModels = (bridge: Awaited<ReturnType<typeof mount>>["bridge"]) =>
  bridge
    .sent("dispatch")
    .flatMap(({ command }) =>
      Predicate.isTagged(command, "SetModel")
        ? [{ model: command.model, tier: command.serviceTier }]
        : []
    );

test.each([
  ["listed", true],
  ["left out of the catalog", false],
])(
  "/fast on a session whose Daybreak Blue is %s and not granted sends nothing",
  async (_, listed) => {
    const { hook, bridge } = await mount("gpt-daybreak-blue-latest", "notGranted", listed);

    expect(hook.result.current.fast(true)).toBeUndefined();
    act(() =>
      hook.result.current.onModel({
        model: "gpt-daybreak-blue-latest",
        effort: "high",
        serviceTier: "priority",
      })
    );
    // The refusal says so once it has read the listing; only then is "nothing sent" an answer.
    await within(document.body).findByText("Couldn't switch", {}, { timeout: 10_000 });
    expect(setModels(bridge)).toEqual([]);
  }
);

test("with Daybreak granted, /fast switches the tier on the same Model", async () => {
  const { hook, bridge } = await mount("gpt-daybreak-blue-latest", "granted", true);

  act(() => hook.result.current.fast(true)?.());
  await act(async () => {
    await drained();
  });
  expect(setModels(bridge)).toEqual([{ model: "gpt-daybreak-blue-latest", tier: "priority" }]);
});

test("a session on a refused Model can still switch to one the account can run", async () => {
  const { hook, bridge } = await mount("gpt-daybreak-blue-latest", "notGranted", true);

  act(() => hook.result.current.onModel({ model: "gpt-6.1-sol", effort: "medium" }));
  await act(async () => {
    await drained();
  });
  expect(setModels(bridge)).toEqual([{ model: "gpt-6.1-sol", tier: undefined }]);
});

test.each([
  ["has", true, "granted"],
  ["lost", false, "notGranted"],
] as const)(
  "on a session whose Daybreak the account %s, /fast is offered: %p",
  async (_, offered, daybreak) => {
    const { hook } = await mount("gpt-6-sol", daybreak, false, true);

    expect(hook.result.current.fast(true) !== undefined).toBe(offered);
  }
);
