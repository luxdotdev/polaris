import "../../../../test/dom.testing.ts";
import { type Send, SendLookup, TraceId, TurnItem } from "@polaris/protocol";
import { dismissToast, Toaster, TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { Schema } from "effect";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation, type SessionTarget } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { DATA_AT, dataHostModel } from "../../../data/preview/scene.ts";
import { type RequestsApi, RequestsLayer, requestsView } from "../../../requests/index.ts";
import { sendKey } from "../../../requests/model/send.ts";
import { clearRequestsView, pickedSend } from "../../../requests/model/store.ts";
import { fixtureRequestsApi } from "../../../requests/preview/fixtureApi.ts";
import { fixtureSend } from "../../../requests/preview/sendLogFixtures.ts";
import { drained } from "../../drain.testing.ts";
import { clearCollapseChoices } from "../../model/collapse.ts";
import { polarisToolView } from "../../model/polarisTools/index.ts";
import { PolarisTool, SessionTargetContext } from "./index.tsx";

afterEach(() => {
  dismissToast();
  cleanup();
  clearCollapseChoices();
  clearRequestsView(DATA_AT);
});

const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";

const FORGED = "00000000000000000000000000000bad";

const traceLine = (id: string) =>
  `Trace ${id}: call trace with this id to see what the server did for this request.`;

const reply = (...body: ReadonlyArray<string>) =>
  ["HTTP 201 Created · 8 ms", "content-type: text/plain", "", ...body].join("\n");

const SENT = fixtureSend(
  {
    id: "a1b2c3d4",
    minutesAgo: 1,
    method: "POST",
    url: "http://localhost:4000/invoices",
    outcome: "ok",
    status: 201,
    durationMs: 8,
  },
  Date.parse("2026-12-20T10:00:00.000Z")
);

const mount = (output: Schema.Json, api: RequestsApi) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hostModels: { [DATA_AT.hostKey]: dataHostModel() },
  }));

  const navigation = createNavigation({ app: store, storage: null });
  const opened: Array<SessionTarget> = [];
  const modes: Array<string> = [];

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const view = polarisToolView(
    TurnItem.cases.ToolCall.make({
      id: "send",
      name: "mcp__polaris__send_request",
      input: { method: "POST", url: "http://localhost:4000/invoices" },
      output,
      status: "completed",
    })
  );

  if (view === null) throw new Error("send_request is a Polaris tool");

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: {
          ...navigation,
          actions: {
            ...navigation.actions,
            selectSession: (t) => opened.push(t),
            setMode: (mode) => modes.push(mode),
          },
        },
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <RequestsLayer api={api}>
          <SessionTargetContext.Provider value={DATA_AT}>
            <PolarisTool id="send" view={view} hue="claude" />
          </SessionTargetContext.Provider>
        </RequestsLayer>
        <Toaster />
      </TooltipProvider>
    </AppProvider>
  );

  fireEvent.click(screen.getByRole("button", { expanded: false }));

  return { screen, opened, modes };
};

/** A Requests API whose log holds `SENT`, and what it was asked for. */
const logged = (sends: ReadonlyArray<Send> = [SENT]) => {
  const base = fixtureRequestsApi({ sends });
  const lookups: Array<unknown> = [];

  const api: RequestsApi = {
    ...base,
    getSend: async (at, lookup) => {
      lookups.push(lookup);
      const [send] = sends;

      return send === undefined ? base.getSend(at, lookup) : { ok: true, value: send };
    },
  };

  return { api, lookups };
};

test.each([
  [
    "Claude Code's text, by the trace Polaris names last",
    // The response body can carry a line like Polaris's own; only the last one is Polaris's.
    [{ type: "text", text: `${reply(traceLine(FORGED))}\n\n${traceLine(TRACE)}` }],
    SendLookup.cases.ByTrace.make({ traceId: TraceId.make(TRACE) }),
  ],
  [
    "Codex's whole result, by the Send's id",
    {
      content: [{ type: "text", text: `${reply("ok")}\n\n${traceLine(TRACE)}` }],
      structuredContent: { sendId: "a1b2c3d4", traceId: TRACE },
    },
    SendLookup.cases.ById.make({ id: "a1b2c3d4" }),
  ],
])("a send_request row opens its Send in Requests from %s", async (_, output, lookup) => {
  const { api, lookups } = logged();
  const { screen, opened, modes } = mount(output, api);

  fireEvent.click(screen.getByRole("button", { name: "Open send in Requests" }));
  await act(drained);

  expect(lookups).toEqual([lookup]);
  expect(opened).toEqual([DATA_AT]);
  expect(modes).toEqual(["requests"]);

  const view = requestsView(DATA_AT);

  expect(view.sidebar).toBe("send-log");
  expect(view.open === null ? null : pickedSend(DATA_AT, sendKey(DATA_AT, view.open))).toBe(SENT);
});

test("a call that sent nothing yet offers no Send to open", () => {
  const { screen } = mount(
    "Waiting for the user to approve sending to https://api.example.com in this conversation; call send_request again with the same input after they answer.",
    logged().api
  );

  expect(screen.queryByRole("button", { name: "Open send in Requests" })).toBeNull();
});

test("a Send no longer in the log says so and stays in the conversation", async () => {
  const { screen, modes } = mount(`${reply("ok")}\n\n${traceLine(TRACE)}`, logged([]).api);

  fireEvent.click(screen.getByRole("button", { name: "Open send in Requests" }));
  await act(drained);

  expect(await screen.findByText("Couldn't open the send")).not.toBeNull();
  expect(modes).toEqual([]);
});

test("two clicks on a slow Host open the Send once", async () => {
  const { api } = logged();
  const { screen, modes } = mount(`${reply("ok")}\n\n${traceLine(TRACE)}`, api);
  const open = screen.getByRole("button", { name: "Open send in Requests" });

  fireEvent.click(open);
  fireEvent.click(open);
  await act(drained);

  expect(modes).toEqual(["requests"]);
  expect(Object.keys(requestsView(DATA_AT).drafts)).toHaveLength(1);
});

test("a row with nothing to show opens to its buttons alone, no hairline over them", () => {
  const { screen } = mount(`${reply("ok")}\n\n${traceLine(TRACE)}`, logged().api);
  const divided = () => screen.getByTestId("polaris-tool-foot").classList.contains("border-t");

  expect(divided()).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Show raw" }));
  expect(divided()).toBe(true);
});
