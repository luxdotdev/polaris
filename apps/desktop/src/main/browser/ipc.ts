/** The `browser.*` requests and feeds in `browserContract.ts`, for the main window or a popped-out one. */
import { Effect, Queue, Stream } from "effect";
import type { IpcError } from "../../shared/api.ts";
import type {
  BrowserAt,
  BrowserRequestInputs,
  BrowserSubscriptionInputs,
  BrowserSubscriptionItems,
} from "../../shared/browserContract.ts";
import type { Feed } from "../ipc/feeds.ts";
import type { Handler } from "../ipc/requests.ts";
import { BrowserTabOpener } from "../../shared/browserContract.ts";
import type { Browsers } from "./index.ts";
import type { Surface } from "./places.ts";
import { BrowserRefused } from "./registry.ts";

const UNAVAILABLE: IpcError = { code: "Unavailable", message: "The browser isn't available" };

const failure = (cause: unknown): IpcError => ({
  code: cause instanceof BrowserRefused ? cause.code : "Defect",
  message: cause instanceof Error ? cause.message : String(cause),
});

type Handlers = { readonly [M in keyof typeof BrowserRequestInputs]: Handler<M> };

/** `surface` is the window that asks: a popped-out one lays out itself and hands its picks over. */
export const browserHandlers = (
  browsers: Browsers | undefined,
  surface: Surface = "output"
): Handlers => {
  const act =
    <I, A>(use: (b: Browsers, input: I) => A) =>
    (input: I) =>
      browsers === undefined
        ? Effect.fail(UNAVAILABLE)
        : Effect.try({ try: () => use(browsers, input), catch: failure });

  const done =
    <I>(use: (b: Browsers, input: I) => void) =>
    (input: I) =>
      Effect.as(act(use)(input), null);

  return {
    "browser.openTab": ({ hostKey, workspaceId, sessionId, url }) =>
      browsers === undefined
        ? Effect.fail(UNAVAILABLE)
        : Effect.tryPromise({
            try: async () => {
              const tab = await browsers.openTab({
                hostKey,
                workspaceId,
                sessionId,
                url,
                openedBy: BrowserTabOpener.cases.User.make({}),
              });

              // A link in the transcript opens where the session's Browser is.
              if (surface === "output") browsers.focusWindow({ hostKey, sessionId });

              return tab;
            },
            catch: failure,
          }),
    "browser.closeTab": done((b, { hostKey, sessionId, tabId }) =>
      b.closeTab(hostKey, sessionId, tabId)
    ),
    "browser.activateTab": done((b, { hostKey, sessionId, tabId }) =>
      b.activateTab(hostKey, sessionId, tabId)
    ),
    "browser.navigate": done((b, { hostKey, sessionId, tabId, url }) =>
      b.navigate(hostKey, sessionId, tabId, url)
    ),
    "browser.back": done((b, { hostKey, sessionId, tabId }) => b.back(hostKey, sessionId, tabId)),
    "browser.forward": done((b, { hostKey, sessionId, tabId }) =>
      b.forward(hostKey, sessionId, tabId)
    ),
    "browser.reload": done((b, { hostKey, sessionId, tabId, ignoreCache }) =>
      b.reload(hostKey, sessionId, tabId, ignoreCache)
    ),
    "browser.devtools": done((b, { hostKey, sessionId, tabId, open }) =>
      b.devtools(hostKey, sessionId, tabId, open)
    ),
    "browser.listTabs": act((b, { hostKey, sessionId }) => b.sessionTabs(hostKey, sessionId).tabs),
    "browser.show": done((b, { hostKey, sessionId, bounds }) =>
      b.show(hostKey, sessionId, bounds, surface)
    ),
    "browser.hide": done((b, { hostKey, sessionId }) => b.hide(hostKey, sessionId, surface)),
    "browser.forget": done((b, { hostKey, sessionIds }) => b.forget(hostKey, sessionIds)),
    "browser.working": done((b, { sessions }) => b.setWorking(sessions)),
    "browser.pick": ({ hostKey, sessionId, tabId }) =>
      browsers === undefined
        ? Effect.fail(UNAVAILABLE)
        : Effect.tryPromise({
            try: async () => {
              const result = await browsers.pick(hostKey, sessionId, tabId);
              const workspaceId = browsers.workspaceOf(hostKey, sessionId);

              if (surface === "window" && result !== null && workspaceId !== null)
                browsers.picked({ hostKey, sessionId, workspaceId, result });

              return result;
            },
            catch: failure,
          }),
    "browser.cancelPick": done((b, { hostKey, sessionId, tabId }) =>
      b.cancelPick(hostKey, sessionId, tabId)
    ),
    "browser.popOut": done((b, input) => b.popOut(input)),
    "browser.bringBack": done((b, at) => b.bringBack(at)),
    "browser.describe": done((b, { about, ...at }) => b.describe(at, about)),
  };
};

type Openers = {
  readonly [K in keyof typeof BrowserSubscriptionInputs]: (
    input: (typeof BrowserSubscriptionInputs)[K]["Type"]
  ) => Feed<K>;
};

/** A feed that hears `listen`'s items until it ends. */
const heard = <A>(listen: (offer: (item: A) => void) => () => void): Stream.Stream<A, IpcError> =>
  Stream.callback<A, IpcError>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => listen((item) => Queue.offerUnsafe(queue, item))),
      (unsubscribe) => Effect.sync(unsubscribe)
    )
  );

const NOT_POPPED_OUT: IpcError = { code: "Forbidden", message: "This window shows no Browser" };

/** `window` is the session a popped-out window is limited to; null for the main window. */
export const browserOpeners = (
  browsers: Browsers | undefined,
  window: BrowserAt | null = null
): Openers => ({
  "browser.tabs": ({ hostKey, sessionId }) =>
    browsers === undefined
      ? Stream.fail(UNAVAILABLE)
      : heard<BrowserSubscriptionItems["browser.tabs"]>((offer) =>
          browsers.subscribe(hostKey, sessionId, offer)
        ),
  "browser.windows": () =>
    browsers === undefined
      ? Stream.fail(UNAVAILABLE)
      : heard<BrowserSubscriptionItems["browser.windows"]>((offer) =>
          browsers.subscribeWindows(offer)
        ),
  "browser.window": () => {
    if (browsers === undefined) return Stream.fail(UNAVAILABLE);

    return window === null
      ? Stream.fail(NOT_POPPED_OUT)
      : heard<BrowserSubscriptionItems["browser.window"]>((offer) =>
          browsers.subscribeWindow(window, offer)
        );
  },
});
