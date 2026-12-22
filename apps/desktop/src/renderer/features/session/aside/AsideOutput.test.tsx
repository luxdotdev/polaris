import "../../../test/dom.testing.ts";
// Loaded first, as the app does: Output alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import {
  Aside,
  AsideAnswerer,
  AsideEntry,
  AsideEntryId,
  AsideId,
  SessionId,
} from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { ConnectionStatusView } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { asPlain } from "../../../store/plain.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { uiKey, useSessionUi } from "../state.ts";
import { SessionOutput } from "../ui/SessionOutput.tsx";
import { pickBrowser } from "../output/browser.ts";
import { ToolsBlock } from "../output/rail/tools.tsx";
import { askFromComposer, asks } from "./requests.ts";
import { asideUi, patchAsideUi } from "./state.ts";
import { drained } from "../drain.testing.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  asks.clear();
});

const sessionId = SessionId.make("s1");

const at = "2026-12-05T10:00:00.000Z";

const entry = (id: string, extra: Partial<AsideEntry> = {}) =>
  AsideEntry.make({
    id: AsideEntryId.make(id),
    question: `Why ${id}?`,
    answer: `Because ${id}.`,
    answeredBy: AsideAnswerer.make({ harness: "claude-code", model: null }),
    status: "answered",
    error: null,
    askedAt: at,
    endedAt: at,
    ...extra,
  });

const aside = (id: string, entries: ReadonlyArray<AsideEntry>, cleared = false) =>
  Aside.make({
    id: AsideId.make(id),
    sessionId,
    openedAt: at,
    clearedAt: cleared ? at : null,
    entries,
  });

const modelOf = (asides: ReadonlyArray<Aside>): SessionModel => ({
  // SAFETY: any positive sequence stands for a synchronized feed here.
  sequence: 1 as SessionModel["sequence"],
  synchronized: true,
  session: { ...asPlain(sessionFixture), state: "working" },
  turns: [],
  pendingApprovals: [],
  asides,
});

let hosts = 0;

/** The session's composer draft, as Bring into session leaves it. */
const Draft = ({ hostKey }: { readonly hostKey: string }) => (
  <output data-testid="draft">{useSessionUi(uiKey(hostKey, sessionId)).draft}</output>
);

const mount = (
  asides: ReadonlyArray<Aside>,
  state: ConnectionStatusView["state"] = "connected",
  capabilities: ConnectionStatusView["capabilities"] = ["session.asides"],
  body: "output" | "rail" = "output"
) => {
  hosts += 1;
  const hostKey = `aside-host-${hosts}`;
  const bridge = installFakeBridge();
  const view = hostView(hostKey, state);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...view, status: { ...view.status, capabilities } }],
    hostModels: {
      [hostKey]: hostModel([{ id: "w1", sessions: [{ id: "s1", state: "working" }] }]),
    },
    sessions: { [sessionKey(hostKey, sessionId)]: modelOf(asides) },
  }));

  const screen = render(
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
        {body === "output" ? (
          <SessionOutput hostKey={hostKey} sessionId={sessionId} />
        ) : (
          <ToolsBlock hostKey={hostKey} sessionId={sessionId} harness="starlight" away={false} />
        )}
        <Draft hostKey={hostKey} />
      </TooltipProvider>
    </AppProvider>
  );

  // A Host without Asides offers no tab until something keeps it (a refusal, an Aside).
  const tab = screen.queryByTestId("output-tab-aside");

  if (tab !== null) fireEvent.click(tab);

  return { screen, bridge, hostKey, store };
};

const settle = () =>
  act(async () => {
    await drained();
  });

const type = (screen: ReturnType<typeof render>, text: string) => {
  const box = screen.getByTestId("aside-composer");

  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
};

describe("Output's Aside tab", () => {
  test("a question asks the Host, and nothing else is sent", async () => {
    const { screen, bridge } = mount([]);

    expect(screen.getByTestId("aside-empty").textContent).toContain("Ask about this session");
    type(screen, "  Why the retry?  ");
    await settle();

    expect(bridge.sent("aside.ask").map((s) => [s.sessionId, s.question])).toEqual([
      [sessionId, "Why the retry?"],
    ]);
    expect(bridge.methods().filter((m) => m !== "aside.ask" && m.startsWith("aside"))).toEqual([]);
  });

  test("/btw from the session's composer brings the Aside tab forward and asks there", async () => {
    const { screen, bridge, hostKey } = mount([]);

    fireEvent.click(screen.getByTestId("output-tab-changes"));
    expect(screen.queryByTestId("aside-output")).toBeNull();

    await act(() =>
      askFromComposer({ hostKey, sessionId, hostLabel: hostKey }, "Why the retry?", true)
    );

    expect(screen.getByTestId("aside-output")).not.toBeNull();
    expect(bridge.sent("aside.ask").map((s) => s.question)).toEqual(["Why the retry?"]);
  });

  test("a /btw the Host refuses reports it unaccepted, so the composer keeps its draft", async () => {
    const { screen, bridge, hostKey } = mount([]);

    bridge.refuse("aside.ask", { code: "AsideRefused", message: "no-runner" });

    const accepted = await act(() =>
      askFromComposer({ hostKey, sessionId, hostLabel: hostKey }, "Why the retry?", true)
    );

    expect([accepted, screen.getByTestId("aside-refusal").textContent]).toEqual([
      false,
      "No harness on this host can answer an aside",
    ]);
  });

  test("/btw over the Browser tab brings the Aside forward, which the Browser would hide", async () => {
    const { screen, bridge, hostKey } = mount([]);

    act(() => pickBrowser(hostKey, sessionId));
    expect(screen.queryByTestId("aside-output")).toBeNull();

    await act(() => askFromComposer({ hostKey, sessionId, hostLabel: hostKey }, "Why?", true));

    expect(screen.getByTestId("aside-output")).not.toBeNull();
    expect(bridge.sent("aside.ask")).toHaveLength(1);
  });

  test("/btw to a Host without Asides is refused here, with why, and asks nothing", async () => {
    const { screen, bridge, hostKey } = mount([]);

    const accepted = await act(() =>
      askFromComposer({ hostKey, sessionId, hostLabel: "studio" }, "Why the retry?", false)
    );

    expect([accepted, screen.getByTestId("aside-refusal").textContent, bridge.methods()]).toEqual([
      false,
      "Polaris on studio can't answer asides · upgrade it",
      [],
    ]);
  });

  test("a refusal arriving after the user typed again leaves the new text alone", async () => {
    const { screen, bridge, hostKey } = mount([]);
    const key = uiKey(hostKey, sessionId);
    let refuse: () => void = () => undefined;

    bridge.answer(
      "aside.ask",
      () =>
        new Promise((resolve) => {
          refuse = () =>
            resolve({ ok: false, error: { code: "AsideRefused", message: "no-runner" } });
        })
    );
    type(screen, "Why the retry?");
    await settle();
    act(() => patchAsideUi(key, { draft: "And the timeout?" }));
    await act(async () => {
      refuse();
      await drained();
    });

    expect([asideUi(key).draft, screen.getByTestId("aside-refusal").textContent]).toEqual([
      "And the timeout?",
      "No harness on this host can answer an aside",
    ]);
  });

  test("once the open Aside is cleared, the tab stays, empty, with the cleared one in history", () => {
    const { screen } = mount([aside("a1", [entry("e1")], true)]);

    expect([
      screen.getByTestId("aside-empty") !== null,
      screen.getByTestId("aside-history").textContent?.includes("1"),
    ]).toEqual([true, true]);
  });

  test("a refused question says why and comes back into the composer", async () => {
    const { screen, bridge } = mount([]);

    bridge.refuse("aside.ask", { code: "AsideRefused", message: "no-transcript" });
    type(screen, "Why the retry?");
    await settle();

    expect(screen.getByTestId("aside-refusal").textContent).toBe(
      "Nothing to answer from yet · send a turn first"
    );
    // SAFETY: the Aside composer is a textarea.
    expect((screen.getByTestId("aside-composer") as HTMLTextAreaElement).value).toBe(
      "Why the retry?"
    );
  });

  test("while one answers, the composer stops it instead of asking", async () => {
    const answering = entry("e2", { status: "answering", answer: "So far", endedAt: null });
    const { screen, bridge } = mount([aside("a1", [entry("e1"), answering])]);

    type(screen, "And then?");
    fireEvent.click(screen.getByTestId("aside-stop"));
    await settle();

    expect(bridge.sent("aside.ask")).toEqual([]);
    expect(bridge.sent("aside.stop").map((s) => String(s.entryId))).toEqual(["e2"]);
  });

  test("Bring into session fills the session's composer and sends nothing", async () => {
    const { screen, bridge } = mount([aside("a1", [entry("e1")])]);

    fireEvent.click(screen.getByText("Bring into session"));
    await settle();

    expect(screen.getByTestId("draft").textContent).toBe(
      "From an aside:\n\nQ: Why e1?\n\nA: Because e1."
    );
    expect(bridge.methods()).toEqual([]);
  });

  test("a failed or stopped answer says so, with what it wrote first", () => {
    const { screen } = mount([
      aside("a1", [
        entry("e1", { status: "failed", answer: "Partly", error: "timed out after 2m" }),
        entry("e2", { status: "stopped", answer: "Half" }),
      ]),
    ]);

    expect(screen.getByTestId("aside-failed").textContent).toBe(
      "Couldn't answer · timed out after 2m"
    );
    const texts = screen.getAllByTestId("aside-entry").map((e) => e.textContent ?? "");

    expect([texts[0]?.includes("Partly"), /Half.*Stopped/.test(texts[1] ?? "")]).toEqual([
      true,
      true,
    ]);
  });

  test("Clear asks the Host; cleared asides stay readable from history", async () => {
    const { screen, bridge } = mount([
      aside("a0", [entry("old")], true),
      aside("a1", [entry("e1")]),
    ]);

    fireEvent.click(screen.getByTestId("aside-clear"));
    await settle();

    expect(bridge.sent("aside.clear").map((s) => s.sessionId)).toEqual([sessionId]);
    expect(screen.getByTestId("aside-history").textContent).toContain("1");
  });

  test("with the Host out of reach it can't ask, and says why", () => {
    const { screen } = mount([aside("a1", [entry("e1")])], "reconnecting");
    // SAFETY: the Aside composer is a textarea.
    const box = screen.getByTestId("aside-composer") as HTMLTextAreaElement;

    expect([box.disabled, box.placeholder.startsWith("Reconnecting to ")]).toEqual([true, true]);
  });
});

describe("the Aside tab's composer and refusal, as one view", () => {
  test("a refusal about the open Aside never shows under a cleared one, where nothing can dismiss it", async () => {
    const { screen, hostKey } = mount([aside("a0", [entry("e0")], true), aside("a1", [])]);

    act(() => patchAsideUi(uiKey(hostKey, sessionId), { refusal: "Nothing to answer from yet" }));
    act(() => patchAsideUi(uiKey(hostKey, sessionId), { viewing: "a0" }));

    expect(screen.queryByTestId("aside-refusal")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to aside" }));
    expect(screen.getByTestId("aside-refusal").textContent).toBe("Nothing to answer from yet");
  });

  test("with the Host away while an answer streams, it shows Stop held, not a bare Ask", () => {
    const { screen } = mount(
      [aside("a1", [entry("e1", { status: "answering", answer: "So far", endedAt: null })])],
      "reconnecting"
    );

    const stop = screen.getByTestId("aside-stop");

    expect(stop.hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: /^Ask/ })).toBeNull();
  });

  test("a Host without Asides: the tab its refusal keeps open can't ask either", async () => {
    const { screen, bridge, hostKey } = mount([], "connected", []);

    await act(() =>
      askFromComposer({ hostKey, sessionId, hostLabel: "studio" }, "Why the retry?", false)
    );
    const box = screen.getByTestId("aside-composer");

    expect(box.hasAttribute("disabled")).toBe(true);
    fireEvent.change(box, { target: { value: "Why the retry?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await settle();

    expect(bridge.methods()).toEqual([]);
  });

  test("a cleared Aside no longer in history drops out of the view and the store", async () => {
    const { screen, hostKey } = mount([aside("a1", [entry("e1")])]);
    const key = uiKey(hostKey, sessionId);

    act(() => patchAsideUi(key, { viewing: "gone" }));
    await settle();

    expect(screen.queryByRole("button", { name: "Back to aside" })).toBeNull();
    expect(asideUi(key).viewing).toBeNull();
  });
});

describe("the Aside where the host can't take it (09-9)", () => {
  const answering = () => [
    aside("a1", [entry("e1", { status: "answering", answer: "So far", endedAt: null })]),
  ];

  test("Clear aside is held on a host without Asides, which would only refuse it", async () => {
    const { screen, bridge } = mount([aside("a1", [entry("e1")])], "connected", []);

    fireEvent.click(screen.getByTestId("aside-clear"));
    await settle();

    expect(screen.getByTestId("aside-clear").hasAttribute("disabled")).toBe(true);
    expect(bridge.methods()).toEqual([]);
  });

  test("with the host away, the tab shows no live answering dot", () => {
    const { screen } = mount(answering(), "reconnecting");

    fireEvent.click(screen.getByTestId("output-tab-changes"));

    expect(screen.queryByTestId("aside-activity")).toBeNull();
  });

  test("with the host away, the rail's Aside row reads its questions, not answering", () => {
    const { screen } = mount(answering(), "reconnecting", ["session.asides"], "rail");
    const row = screen.getByTestId("output-rail-aside");

    expect(row.textContent).toContain("1 question");
    expect([row.textContent?.includes("answering"), screen.queryByLabelText("Answering")]).toEqual([
      false,
      null,
    ]);
  });

  test("while the host is there, the tab and the rail show the answer streaming", () => {
    const tab = mount(answering());

    fireEvent.click(tab.screen.getByTestId("output-tab-changes"));
    expect(tab.screen.queryByTestId("aside-activity")).not.toBeNull();
    cleanup();

    const rail = mount(answering(), "connected", ["session.asides"], "rail");

    expect(rail.screen.getByTestId("output-rail-aside").textContent).toContain("answering");
  });
});

describe("asking in the Aside, as one action (09-9)", () => {
  test("an ask that throws says why and leaves the composer ready to ask again", async () => {
    const { screen, bridge } = mount([]);

    bridge.answer("aside.ask", () => Promise.reject(new Error("The bridge went away")));
    type(screen, "Why the retry?");
    await settle();
    const said = screen.getByTestId("aside-refusal").textContent;

    bridge.answerOk("aside.ask", { asideId: "a1", entryId: "e1" });
    type(screen, "Why the retry?");
    await settle();

    expect([said, bridge.sent("aside.ask").length]).toEqual(["The bridge went away", 2]);
  });

  test("a taken ask keeps the composer asking until its entry is on the feed, so it asks once", async () => {
    const { screen, bridge, hostKey, store } = mount([]);

    bridge.answerOk("aside.ask", { asideId: "a1", entryId: "e1" });
    type(screen, "Why the retry?");
    await settle();
    type(screen, "Why the retry?");
    await settle();

    expect(bridge.sent("aside.ask")).toHaveLength(1);
    act(() =>
      store.setState((s) => ({
        sessions: {
          ...s.sessions,
          [sessionKey(hostKey, sessionId)]: modelOf([aside("a1", [entry("e1")])]),
        },
      }))
    );
    type(screen, "And the timeout?");
    await settle();

    expect(bridge.sent("aside.ask").map((s) => s.question)).toEqual([
      "Why the retry?",
      "And the timeout?",
    ]);
  });
});
