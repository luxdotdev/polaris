/**
 * The Web App's entry: the first run until this browser may open the Account's Hosts, then the
 * Desktop App's renderer over the Relay with Your hosts laid over its stage once.
 */
import { Schema } from "effect";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { webAuth } from "../auth/webAuth.ts";
import type { MountedWebApp } from "../mount.tsx";
import {
  AddPasskeyCard,
  BrowserLimitCard,
  OpeningCard,
  PasskeyCard,
  SignInCard,
  UnreachableCard,
} from "./AuthCards.tsx";
import { type OnExpired, type WebAuth, type WebSession } from "./auth.ts";
import { FirstRun, FirstRunEvent, firstRunAt, type OpenFailure, stepFirstRun } from "./firstRun.ts";
import type { HostRow } from "./hostRows.ts";
import { directoryHintsOf, hostRowsOf } from "./liveRows.ts";
import { YourHosts } from "./YourHosts.tsx";

export interface OpenedApp {
  readonly app: MountedWebApp;
  readonly close: () => void;
}

/** Mounts the renderer for a session; tests and previews pass their own bridge. */
export type OpenApp = (element: HTMLElement, session: WebSession, signOut: () => void) => OpenedApp;

/** What moves the user on from Your hosts: any change of place, a new session or Settings. */
const movedOn = (app: MountedWebApp, onMove: () => void) =>
  app.navigation.store.subscribe((next, prev) => {
    if (
      next.mode !== prev.mode ||
      next.sessionId !== prev.sessionId ||
      next.workspaceId !== prev.workspaceId ||
      next.settings !== prev.settings ||
      next.newSessionAsks !== prev.newSessionAsks
    )
      onMove();
  });

export interface HostsOverlayProps {
  readonly app: MountedWebApp;
  readonly session: WebSession;
  readonly server: string;
  /** Fixed rows for previews; live from the store otherwise. */
  readonly rows?: ReadonlyArray<HostRow> | undefined;
  readonly onDone: () => void;
  readonly onSignOut: () => void;
}

export const HostsOverlay = ({
  app,
  session,
  server,
  rows,
  onDone,
  onSignOut,
}: HostsOverlayProps) => {
  const store = app.connection.store;
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const directory = useSyncExternalStore(session.hosts.subscribe, session.hosts.hosts);
  const hints = useMemo(() => directoryHintsOf(directory), [directory]);

  // Your hosts tells time from when it opened; its rows move with the store, not a clock.
  const [now] = useState(Date.now);

  useEffect(() => {
    return movedOn(app, onDone);
  }, [app, onDone]);

  return (
    <div className="bg-ground fixed inset-x-0 top-13 bottom-0 z-10 px-2 pb-2">
      <div className="bg-panel h-full overflow-y-auto rounded-[10px]">
        <YourHosts
          handle={session.account.handle}
          server={server}
          rows={rows ?? hostRowsOf(state.hosts, state.hostModels, hints)}
          now={now}
          onSignOut={onSignOut}
          onOpen={() => {
            app.navigation.actions.setMode("orchestrate");
            onDone();
          }}
        />
      </div>
    </div>
  );
};

export interface FirstRunViewProps {
  readonly auth: WebAuth;
  readonly openApp: OpenApp | undefined;
  readonly appElement: HTMLElement;
  readonly overlayElement: HTMLElement;
  /** Preview only: start in this state instead of asking the Account Server. */
  readonly initial?: FirstRun | undefined;
  readonly previewRows?: ReadonlyArray<HostRow> | undefined;
}

/** W2's client throws an Error named `BrowserUnsupported` when this browser can't take part. */
const isUnsupported = Schema.is(Schema.Struct({ name: Schema.Literal("BrowserUnsupported") }));

const useOpenSession = (
  props: FirstRunViewProps,
  state: FirstRun,
  dispatch: (event: FirstRunEvent) => void
) => {
  const release = useRef<(() => void) | undefined>(undefined);
  const opened = useRef<{ readonly app: OpenedApp; readonly overlay: Root } | null>(null);

  const close = useCallback(() => {
    opened.current?.overlay.unmount();
    opened.current?.app.close();
    opened.current = null;
    release.current?.();
    release.current = undefined;
  }, []);

  const signOut = useCallback(() => {
    close();
    const done = () => dispatch(FirstRunEvent.SignedOut());
    // The pending logout guard keeps sign-in unavailable until the BFF confirms it.
    void props.auth.signOut().then(done, done);
  }, [close, dispatch, props.auth]);

  useEffect(() => {
    if (!FirstRun.$is("Opening")(state)) return;
    release.current?.();
    release.current = undefined;
    let live = true;

    const onExpired: OnExpired = (reason, stop) => {
      close();
      release.current = stop;
      dispatch(FirstRunEvent.Expired({ reason }));
    };

    props.auth.open(onExpired).then(
      (result) => {
        const stop = "close" in result ? result.close : undefined;

        if (!live) return stop?.();
        release.current = stop;
        dispatch(FirstRunEvent.Opened({ result }));
      },
      (error) => {
        const reason: OpenFailure = isUnsupported(error) ? "unsupported" : "unreachable";

        if (!live) return;

        if (props.auth.logout?.pending()) dispatch(FirstRunEvent.SignedOut());
        else dispatch(FirstRunEvent.OpenFailed({ reason }));
      }
    );

    return () => {
      live = false;
    };
  }, [state, props.auth, dispatch, close]);

  useEffect(() => {
    if (!FirstRun.$is("Open")(state) || opened.current !== null) return;
    let live = true;

    const mount = (openApp: OpenApp) => {
      if (!live) return;
      const app = openApp(props.appElement, state.session, signOut);
      const overlay = createRoot(props.overlayElement);

      opened.current = { app, overlay };
      overlay.render(
        <HostsOverlay
          app={app.app}
          session={state.session}
          server={props.auth.server.label}
          rows={props.previewRows}
          onSignOut={signOut}
          onDone={() => overlay.render(null)}
        />
      );
    };

    // Renderer stores read persisted drafts at module initialization, not just at mount.
    if (props.openApp) mount(props.openApp);
    else void import("../mount.tsx").then(({ openRelayApp }) => mount(openRelayApp));

    return () => {
      live = false;
    };
  }, [state, props, signOut]);

  useEffect(() => close, [close]);

  return signOut;
};

const noLogout = () => false;

const noSubscription = () => () => {};

export const FirstRunView = (props: FirstRunViewProps) => {
  const [state, dispatch] = useReducer(stepFirstRun, props.initial ?? firstRunAt(location.search));
  const signOut = useOpenSession(props, state, dispatch);
  const { auth } = props;
  const server = auth.server.label;

  const pending = useSyncExternalStore(
    auth.logout?.subscribe ?? noSubscription,
    auth.logout?.pending ?? noLogout
  );

  return FirstRun.$match(state, {
    Opening: () => <OpeningCard server={server} />,
    Unreachable: ({ reason }) => (
      <UnreachableCard
        server={server}
        reason={reason}
        onRetry={() => dispatch(FirstRunEvent.Retry())}
      />
    ),
    SignIn: ({ leaving, again }) =>
      pending && auth.logout ? (
        <UnreachableCard server={server} reason="unreachable" onRetry={auth.logout.retry} />
      ) : (
        <SignInCard
          server={server}
          leaving={leaving}
          again={again}
          onSignIn={(method) => {
            dispatch(FirstRunEvent.SignIn({ method }));
            auth.signIn(method);
          }}
        />
      ),
    Passkey: ({ account, leaving }) => (
      <PasskeyCard
        server={server}
        account={account}
        leaving={leaving}
        onConfirm={() => {
          dispatch(FirstRunEvent.StepUp());
          auth.stepUp();
        }}
        onSignOut={signOut}
      />
    ),
    AddPasskey: ({ account }) => (
      <AddPasskeyCard
        server={server}
        settingsUrl={auth.server.settingsUrl}
        account={account}
        onCheckAgain={() => dispatch(FirstRunEvent.Retry())}
        onSignOut={signOut}
      />
    ),
    BrowserLimit: ({ account }) => (
      <BrowserLimitCard
        server={server}
        settingsUrl={auth.server.settingsUrl}
        account={account}
        onCheckAgain={() => dispatch(FirstRunEvent.Retry())}
        onSignOut={signOut}
      />
    ),
    Open: () => null,
  });
};

export interface StartOptions {
  readonly auth: WebAuth;
  readonly openApp?: OpenApp;
  readonly initial?: FirstRun;
  readonly previewRows?: ReadonlyArray<HostRow>;
}

/** Mounts the Web App in `root`: the first run, then the app beside it. */
export const startWebApp = (root: HTMLElement, options: StartOptions): (() => void) => {
  // A refused callback bypasses Opening. The query string alone cannot establish session loss.
  if (options.auth === webAuth && FirstRun.$is("SignIn")(firstRunAt(location.search)))
    void webAuth.checkRefusedSignIn().catch(() => {});
  const first = document.createElement("div");
  const app = document.createElement("div");
  const overlay = document.createElement("div");

  first.className = "contents";
  app.className = "h-full empty:hidden";
  root.replaceChildren(first, app, overlay);

  const reactRoot = createRoot(first);

  reactRoot.render(
    <FirstRunView
      auth={options.auth}
      openApp={options.openApp}
      appElement={app}
      overlayElement={overlay}
      initial={options.initial}
      previewRows={options.previewRows}
    />
  );

  return () => reactRoot.unmount();
};
