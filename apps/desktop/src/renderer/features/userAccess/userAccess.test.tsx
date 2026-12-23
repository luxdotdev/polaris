import "../../test/dom.testing.ts";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { dismissToast, Toaster } from "@polaris/ui";
import { UserAccessId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { HostView, MachineView } from "../../../shared/api.ts";
import type { UserAccessView } from "../../../shared/userAccessContract.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { AppProvider } from "../../shell/hooks.ts";
import { noteHostKinds } from "../../store/hostKinds.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../test/bridge.testing.ts";
import { standInBridge } from "../bridge.ts";
import { refusalText } from "../session/dispatch.ts";
import { allowRequest, denyRequest } from "./actions.ts";
import { DesktopAppsCard, UserAccessNotice } from "./DesktopAppsCard.tsx";
import { CAPABILITY } from "./model.ts";
import { setUserAccess, userAccess } from "./store.ts";
import { resetUserAccessWatcher, UserAccessWatcher } from "./Watcher.tsx";

let fake: FakeBridge;

beforeEach(() => {
  resetUserAccessWatcher();
  userAccess.setState({}, true);
  fake = installFakeBridge();
});

afterEach(() => {
  cleanup();
  resetUserAccessWatcher();
  // A refusal's toast is the action's, not the watcher's; Sonner would keep it for the next test.
  dismissToast();
  noteHostKinds([]);
  userAccess.setState({}, true);
  standInBridge(null);
});

const NOW = Date.parse("2026-11-16T12:00:00Z");

const studio = {
  id: UserAccessId.make("1".repeat(16)),
  label: "Vega Studio",
  enrolledAt: "2026-11-13T12:00:00Z",
};

const laptop = {
  id: UserAccessId.make("2".repeat(16)),
  label: "MacBook Pro",
  enrolledAt: "2026-11-16T11:58:00Z",
};

const request = { ...laptop, code: "4F2-91C", requestedAt: "2026-11-16T11:59:00Z" };

const app = (value: typeof studio, connected: boolean) => ({ ...value, self: false, connected });

const held = (requests: ReadonlyArray<typeof request> = []): UserAccessView => ({
  standing: "held",
  code: null,
  enrolled: [{ ...studio, self: true, connected: true }, app(laptop, false)],
  requests,
});

const waiting: UserAccessView = {
  standing: "waiting",
  code: "4F2-91C",
  enrolled: [],
  requests: [],
};

const denied: UserAccessView = { standing: "none", code: null, enrolled: [], requests: [] };

const machine: MachineView = {
  daemon: null,
  key: "pi",
  kind: "ssh",
  label: "attic-rpi",
  colour: null,
  alias: "attic-rpi",
  target: null,
  enabled: true,
  forwardAgent: false,
  remoteCommand: null,
  status: null,
  install: null,
};

const host = (capabilities: ReadonlyArray<string>, epoch = 1): HostView => {
  const base = hostView("pi");

  // SAFETY: the test names capabilities as the Daemon announces them.
  return {
    ...base,
    label: "attic-rpi",
    status: { ...base.status, capabilities: [...capabilities], epoch },
  } as HostView;
};

const watch = (hosts: ReadonlyArray<HostView>) => {
  const store = createStore<AppState>(() => ({ ...initialState, hosts }));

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
      <UserAccessWatcher />
      <Toaster />
    </AppProvider>
  );

  return (next: ReadonlyArray<HostView>) => act(() => store.setState({ hosts: next }));
};

const feed = () => {
  const opened = fake.feeds("userAccess.watch").at(-1);

  if (opened === undefined) throw new Error("no user access feed was opened");

  return opened;
};

test("a desktop app that holds user access is asked about a new one once, and Allow enrols it", async () => {
  const sent: Array<unknown> = [];

  fake.answer("userAccess.allow", (input) => {
    sent.push(input);

    return { ok: true, value: app(laptop, true) };
  });
  watch([host([CAPABILITY])]);

  act(() => feed().listener.items([held([request])]));
  act(() => feed().listener.items([held([request])]));

  const titles = await screen.findAllByText("Allow MacBook Pro on attic-rpi?");

  expect(titles).toHaveLength(1);
  expect(
    screen.getByText("Only if it shows 4F2-91C. Allowing grants user access on attic-rpi.")
  ).toBeDefined();

  act(() => screen.getByRole("button", { name: "Allow" }).click());

  await waitFor(() => expect(sent).toEqual([{ hostKey: "pi", id: laptop.id }]));
});

test("a request answered on another desktop app takes its toast down here", async () => {
  watch([host([CAPABILITY])]);
  act(() => feed().listener.items([held([request])]));
  await screen.findByText("Allow MacBook Pro on attic-rpi?");

  act(() => feed().listener.items([held()]));

  // Dismissed: the toaster marks it removed, then unmounts it after its exit.
  await waitFor(() => {
    const toast = screen
      .queryByText("Allow MacBook Pro on attic-rpi?")
      ?.closest("[data-sonner-toast]");

    expect(toast?.getAttribute("data-removed") ?? "true").toBe("true");
  });
});

test("a host without enrolment opens no feed; one with it says where this desktop app stands", () => {
  const set = watch([host([])]);

  expect(fake.feeds("userAccess.watch")).toHaveLength(0);

  set([host([CAPABILITY])]);
  act(() => feed().listener.items([waiting]));

  expect(userAccess.getState().pi?.standing).toBe("waiting");
});

test("the host page lists the allowed desktop apps, this one marked, and who is asking with its code", () => {
  setUserAccess("pi", held([request]));
  const { container } = render(<DesktopAppsCard machine={machine} now={NOW} />);
  const text = container.textContent ?? "";

  expect(text).toContain("2 allowed · 1 asking");
  expect(text).toContain("MacBook Pro is asking");
  expect(text).toContain("Allow it only if it shows 4F2-91C");
  expect(text).toContain("This desktop app · allowed 3d ago");
  expect(text).toContain("allowed 2m ago");
});

test("revoking asks in place with what stops, then revokes that desktop app", async () => {
  const sent: Array<unknown> = [];

  fake.answer("userAccess.revoke", (input) => {
    sent.push(input);

    return { ok: true, value: app(laptop, false) };
  });
  setUserAccess("pi", held());
  render(<DesktopAppsCard machine={machine} now={NOW} />);

  act(() => screen.getAllByRole("button", { name: "Revoke" })[1]?.click());

  expect(
    screen.getByText("MacBook Pro loses user access on attic-rpi now. It can ask again.")
  ).toBeDefined();
  expect(sent).toEqual([]);

  act(() => screen.getByRole("button", { name: "Revoke MacBook Pro" }).click());

  await waitFor(() => expect(sent).toEqual([{ hostKey: "pi", id: laptop.id }]));
});

test("the only allowed desktop app has no Revoke and says what to do first", () => {
  setUserAccess("pi", {
    standing: "held",
    code: null,
    enrolled: [{ ...studio, self: true, connected: true }],
    requests: [],
  });
  const { container } = render(<DesktopAppsCard machine={machine} now={NOW} />);

  expect(screen.queryByRole("button", { name: "Revoke" })).toBeNull();
  expect(container.textContent).toContain(
    "This desktop app · allowed 3d ago. Allow another before revoking it."
  );
});

test("a waiting desktop app shows its code and no list; one that holds access shows no notice", () => {
  setUserAccess("pi", waiting);

  const page = render(
    <>
      <UserAccessNotice machine={machine} />
      <DesktopAppsCard machine={machine} now={NOW} />
    </>
  );

  expect(page.container.textContent).toBe(
    "This desktop app is waiting to be allowed on attic-rpi. Read-only until allowed. Allow it from a desktop app that already uses attic-rpi; it shows the same code.4F2-91C"
  );

  act(() => setUserAccess("pi", held()));

  expect(page.queryByTestId("user-access-notice")).toBeNull();
});

test("a refused approval says who allows this desktop app, or how to ask again", () => {
  noteHostKinds([{ key: "pi", kind: "ssh", label: "attic-rpi" }]);

  const refused = {
    code: "UserAccessRequired",
    message: "dispatch:RespondToApproval is only for a Desktop App this Host has enrolled",
  };

  setUserAccess("pi", waiting);
  expect(refusalText(refused, "pi")).toBe(
    "This desktop app can't approve on attic-rpi yet. Allow it from a desktop app that already uses attic-rpi; both show the code 4F2-91C."
  );

  setUserAccess("pi", denied);
  expect(refusalText(refused, "pi")).toBe(
    "This desktop app isn't allowed to approve on attic-rpi. Reconnect to attic-rpi to ask again."
  );
});

const TITLE = "Allow MacBook Pro on attic-rpi?";

/** Sonner shows a toast on its next timer; one set after it runs after it. */
const settled = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 0)));

/** As `settled`, once Sonner has also taken down what was dismissed, two frames later. */
const settledDismissals = async () => {
  await act(
    async () =>
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))
      )
  );
  await settled();
};

const toastGone = (title: string) =>
  waitFor(() => {
    const toast = screen.queryByText(title)?.closest("[data-sonner-toast]");

    expect(toast?.getAttribute("data-removed") ?? "true").toBe("true");
  });

test("a feed that ends, or a host that drops, takes its Allow/Deny toast down", async () => {
  const set = watch([host([CAPABILITY])]);
  act(() => feed().listener.items([held([request])]));
  await screen.findByText(TITLE);

  act(() => feed().listener.end?.(null));
  await toastGone(TITLE);

  set([host([CAPABILITY], 2)]);
  act(() => feed().listener.items([held([request])]));
  await screen.findByText(TITLE);

  const away = host([CAPABILITY], 2);
  set([{ ...away, status: { ...away.status, state: "offline" } }]);
  await toastGone(TITLE);
});

test("Allow in the toast, then Deny on the host page before the host answers: only Allow is sent", async () => {
  let answer: (() => void) | null = null;
  fake.answer(
    "userAccess.allow",
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ ok: true, value: app(laptop, true) });
      })
  );
  watch([host([CAPABILITY])]);
  act(() => feed().listener.items([held([request])]));
  render(<DesktopAppsCard machine={machine} now={NOW} />);
  await screen.findByText(TITLE);

  const toast = screen.getByText(TITLE).closest("[data-sonner-toast]");

  const allow = [...(toast?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === "Allow"
  );

  act(() => allow?.click());

  const deny = within(screen.getByTestId("desktop-apps-card")).getByRole("button", {
    name: "Deny",
  });

  expect(deny).toHaveProperty("disabled", true);

  act(() => deny.click());

  await act(async () => {
    answer?.();
    await Promise.resolve();
  });
  expect(fake.methods().filter((m) => m === "userAccess.allow" || m === "userAccess.deny")).toEqual(
    ["userAccess.allow"]
  );
  expect(deny).toHaveProperty("disabled", true);
});

test("a desktop app that doesn't hold user access is never asked, even if the view lists requests", async () => {
  watch([host([CAPABILITY])]);
  act(() => feed().listener.items([{ ...waiting, requests: [request] }]));
  await settled();

  expect(screen.queryByText(TITLE)).toBeNull();
});

test("a host renamed while a request asks: the toast names it as it is called now", async () => {
  const set = watch([host([CAPABILITY])]);
  act(() => feed().listener.items([held([request])]));
  await screen.findByText(TITLE);

  set([{ ...host([CAPABILITY]), label: "garage-pi" }]);
  act(() => feed().listener.items([held([request])]));

  await screen.findByText("Allow MacBook Pro on garage-pi?");
  await toastGone(TITLE);
});

test("a request answered once is answered: a second answer, either way, is never sent", async () => {
  fake.answerOk("userAccess.allow", app(laptop, true));
  fake.answerOk("userAccess.deny", undefined);

  await Promise.all([allowRequest("pi", request), allowRequest("pi", request)]);
  await denyRequest("pi", request);

  expect(fake.methods()).toEqual(["userAccess.allow"]);
});

test("an answer that lands after its request left the feed doesn't swallow the next request with that id", async () => {
  let answer: (() => void) | null = null;
  fake.answer(
    "userAccess.allow",
    () =>
      new Promise((resolve) => {
        answer = () => resolve({ ok: true, value: app(laptop, true) });
      })
  );
  watch([host([CAPABILITY])]);
  act(() => feed().listener.items([held([request])]));
  await screen.findByText(TITLE);
  act(() => void allowRequest("pi", request));

  act(() => feed().listener.items([held([])]));
  await act(async () => {
    answer?.();
    await Promise.resolve();
  });

  act(() => feed().listener.items([held([{ ...request, requestedAt: "2026-11-16T12:05:00Z" }])]));
  render(<DesktopAppsCard machine={machine} now={NOW} />);

  await screen.findByText(TITLE);
  const card = within(screen.getByTestId("desktop-apps-card"));
  expect(card.getByRole("button", { name: "Allow" })).toHaveProperty("disabled", false);
  expect(card.getByRole("button", { name: "Deny" })).toHaveProperty("disabled", false);
});

const liveToasts = (title: string) =>
  screen
    .queryAllByText(title)
    .map((node) => node.closest("[data-sonner-toast]"))
    .filter((toast) => toast !== null && toast.getAttribute("data-removed") !== "true");

test("an Allow the host refuses asks again in a toast, and a later update of the feed keeps it up", async () => {
  fake.answer("userAccess.allow", () => ({
    ok: false,
    error: { code: "Unknown", message: "The host is busy" },
  }));
  watch([host([CAPABILITY])]);
  act(() => feed().listener.items([held([request])]));
  await screen.findByText(TITLE);

  const toast = screen.getByText(TITLE).closest("[data-sonner-toast]");

  const allow = [...(toast?.querySelectorAll("button") ?? [])].find(
    (b) => b.textContent === "Allow"
  );

  act(() => allow?.click());

  // The one pressed goes; the one that asks again is another toast.
  await waitFor(() => {
    const [again, ...others] = liveToasts(TITLE);

    expect(others).toEqual([]);
    expect(again === undefined || again === toast).toBe(false);
  });

  act(() => feed().listener.items([held([request])]));
  await settledDismissals();

  expect(liveToasts(TITLE)).toHaveLength(1);
});
