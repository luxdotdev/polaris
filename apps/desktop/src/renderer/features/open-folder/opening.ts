/**
 * Opening a folder from the ⌘O dialog (catalog 07-8, ADR 0145): one machine for the dialog, kept
 * outside it. Every step (the OS picker, making the folder, git init, registering the Workspace)
 * carries a token, so a reply after a Dismiss or for an older open never lands.
 */
import type { WorkspaceId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

export interface OpenError {
  readonly hostKey: string;
  readonly message: string;
}

export interface OpeningContext {
  /** The newest step's token; a reply with any other is dropped. 0 once dismissed. */
  readonly token: number;
  readonly hostKey: string | null;
  readonly path: string | null;
  /** The last failure, for the Host it happened on; cleared by the next open or an edit. */
  readonly error: OpenError | null;
}

export type OpeningEvent =
  | { readonly type: "pick"; readonly token: number; readonly hostKey: string }
  | { readonly type: "picked"; readonly token: number; readonly path: string | null }
  | {
      readonly type: "open";
      readonly token: number;
      readonly hostKey: string;
      readonly path: string;
    }
  | {
      readonly type: "create";
      readonly token: number;
      readonly hostKey: string;
      readonly path: string;
    }
  | {
      readonly type: "made";
      readonly token: number;
      readonly error: string | null;
      /** The Host can `git init` it. */
      readonly init: boolean;
    }
  | { readonly type: "initialized"; readonly token: number; readonly error: string | null }
  | {
      readonly type: "shown";
      readonly token: number;
      readonly workspaceId: WorkspaceId | null;
      readonly error: string | null;
    }
  | { readonly type: "edit" }
  | { readonly type: "dismiss" };

/** Where an open ended: the Workspace to select, or a git init that failed on a folder now open. */
export type OpeningEmitted =
  | {
      readonly type: "opened";
      readonly hostKey: string;
      readonly path: string;
      readonly workspaceId: WorkspaceId;
    }
  | { readonly type: "noRepository"; readonly path: string; readonly message: string };

const START: OpeningContext = { token: 0, hostKey: null, path: null, error: null };

const begin =
  (target: "picking" | "opening" | "making") =>
  ({ event }: { event: { token: number; hostKey: string; path?: string } }) => ({
    target,
    context: { token: event.token, hostKey: event.hostKey, path: event.path ?? null, error: null },
  });

/** Ends the open on the Host it was for, with `message`. */
const fail = (context: OpeningContext, message: string) => ({
  target: "idle" as const,
  context: { ...context, error: { hostKey: context.hostKey ?? "", message } },
});

export const openingMachine = createMachine({
  id: "openFolder",
  schemas: {
    context: types<OpeningContext>(),
    events: {
      pick: types<{ readonly token: number; readonly hostKey: string }>(),
      picked: types<{ readonly token: number; readonly path: string | null }>(),
      open: types<{ readonly token: number; readonly hostKey: string; readonly path: string }>(),
      create: types<{ readonly token: number; readonly hostKey: string; readonly path: string }>(),
      made: types<{
        readonly token: number;
        readonly error: string | null;
        readonly init: boolean;
      }>(),
      initialized: types<{ readonly token: number; readonly error: string | null }>(),
      shown: types<{
        readonly token: number;
        readonly workspaceId: WorkspaceId | null;
        readonly error: string | null;
      }>(),
      edit: types<Record<string, never>>(),
      dismiss: types<Record<string, never>>(),
    },
    emitted: {
      opened: types<{
        readonly hostKey: string;
        readonly path: string;
        readonly workspaceId: WorkspaceId;
      }>(),
      noRepository: types<{ readonly path: string; readonly message: string }>(),
    },
  },
  context: START,
  initial: "idle",
  on: { dismiss: () => ({ target: ".idle" as const, context: START }) },
  states: {
    idle: {
      on: {
        pick: begin("picking"),
        open: begin("opening"),
        create: begin("making"),
        edit: ({ context }) =>
          context.error === null ? undefined : { context: { ...context, error: null } },
      },
    },
    /** The OS folder picker is up: rows and the path field wait for it. */
    picking: {
      on: {
        picked: ({ context, event }) => {
          if (event.token !== context.token) return undefined;

          return event.path === null
            ? { target: "idle" as const }
            : { target: "opening" as const, context: { ...context, path: event.path } };
        },
      },
    },
    making: {
      on: {
        made: ({ context, event }) => {
          if (event.token !== context.token) return undefined;

          if (event.error !== null) return fail(context, event.error);

          return { target: event.init ? ("initializing" as const) : ("opening" as const) };
        },
      },
    },
    /** The folder is made: whatever git init says, it is opened. */
    initializing: {
      on: {
        initialized: ({ context, event }, enq) => {
          if (event.token !== context.token) return undefined;

          if (event.error !== null)
            enq.emit({ type: "noRepository", path: context.path ?? "", message: event.error });

          return { target: "opening" as const };
        },
      },
    },
    opening: {
      on: {
        shown: ({ context, event }, enq) => {
          if (event.token !== context.token) return undefined;

          if (event.workspaceId === null) return fail(context, event.error ?? "Couldn't open it");
          enq.emit({
            type: "opened",
            hostKey: context.hostKey ?? "",
            path: context.path ?? "",
            workspaceId: event.workspaceId,
          });

          return { target: "idle" as const, context: START };
        },
      },
    },
  },
});

export type OpeningSnapshot = ReturnType<typeof openingMachine.resolveState>;

/** What the dialog shows for the Host in view. */
export interface OpeningView {
  /** A step is out: the rows, the path field and the Host choice wait for it. */
  readonly busy: boolean;
  /** The last failure, only on the Host it happened on. */
  readonly error: string | null;
}

export const openingViewOf = (snapshot: OpeningSnapshot, hostKey: string): OpeningView => {
  const { error } = snapshot.context;

  return {
    busy: snapshot.value !== "idle",
    error: error !== null && error.hostKey === hostKey ? error.message : null,
  };
};

/** Each step's reply; a thrown one reads as a failure with its message. */
export interface OpeningClient {
  readonly pick: () => Promise<string | null>;
  readonly make: (hostKey: string, path: string) => Promise<string | null>;
  /** null when it took; else why git refused, or a missing first commit's note. */
  readonly init: (hostKey: string, path: string) => Promise<string | null>;
  readonly show: (
    hostKey: string,
    path: string,
    origin?: "created"
  ) => Promise<{ readonly workspaceId: WorkspaceId } | { readonly error: string }>;
}

/** The dialog's one key: there is one ⌘O dialog. */
const DIALOG = "dialog";

const isOpened = (e: { readonly type: string }): e is Extract<OpeningEmitted, { type: "opened" }> =>
  e.type === "opened";

const isNotice = (e: {
  readonly type: string;
}): e is Extract<OpeningEmitted, { type: "noRepository" }> => e.type === "noRepository";

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export interface Opened {
  readonly hostKey: string;
  readonly path: string;
  readonly workspaceId: WorkspaceId;
}

export interface Openings {
  readonly get: () => OpeningSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** The Workspace to select once the open lands, or null if it failed or was superseded. */
  readonly open: (client: OpeningClient, hostKey: string, path: string) => Promise<Opened | null>;
  readonly create: (
    client: OpeningClient,
    hostKey: string,
    path: string,
    canInit: boolean
  ) => Promise<Opened | null>;
  readonly pick: (client: OpeningClient, hostKey: string) => Promise<Opened | null>;
  /** The path typed changed: an earlier failure goes. */
  readonly edit: () => void;
  /** The dialog closed: any open in flight lands nowhere. */
  readonly dismiss: () => void;
  readonly clear: () => void;
}

export const createOpenings = (
  notify: (notice: { readonly path: string; readonly message: string }) => void
): Openings => {
  const store = createMachineStore(openingMachine);
  let tokens = 0;

  const step = (event: OpeningEvent) => store.step(DIALOG, event);

  const show = async (
    client: OpeningClient,
    token: number,
    hostKey: string,
    path: string,
    origin?: "created"
  ) => {
    const shown = await client
      .show(hostKey, path, origin)
      .catch((cause: unknown) => ({ error: messageOf(cause) }));

    const { emitted } = step(
      "workspaceId" in shown
        ? { type: "shown", token, workspaceId: shown.workspaceId, error: null }
        : { type: "shown", token, workspaceId: null, error: shown.error }
    );

    return emitted.filter(isOpened)[0] ?? null;
  };

  const open = async (client: OpeningClient, hostKey: string, path: string) => {
    const token = ++tokens;

    if (!store.send(DIALOG, { type: "open", token, hostKey, path })) return null;

    return show(client, token, hostKey, path);
  };

  const create = async (client: OpeningClient, hostKey: string, path: string, canInit: boolean) => {
    const token = ++tokens;

    if (!store.send(DIALOG, { type: "create", token, hostKey, path })) return null;
    const made = await client.make(hostKey, path).catch(messageOf);

    if (!step({ type: "made", token, error: made, init: canInit }).changed || made !== null)
      return null;

    if (canInit) {
      const refused = await client.init(hostKey, path).catch(messageOf);
      const initialized = step({ type: "initialized", token, error: refused });

      if (!initialized.changed) return null;

      for (const notice of initialized.emitted.filter(isNotice)) notify(notice);
    }

    return show(client, token, hostKey, path, "created");
  };

  const pick = async (client: OpeningClient, hostKey: string) => {
    const token = ++tokens;

    if (!store.send(DIALOG, { type: "pick", token, hostKey })) return null;
    const path = await client.pick().catch(() => null);

    if (!step({ type: "picked", token, path }).changed || path === null) return null;

    return show(client, token, hostKey, path);
  };

  return {
    get: () => store.get(DIALOG),
    subscribe: store.subscribe,
    open,
    create,
    pick,
    edit: () => void store.send(DIALOG, { type: "edit" }),
    dismiss: () => void store.send(DIALOG, { type: "dismiss" }),
    clear: store.clear,
  };
};

export const useOpening = (openings: Openings, hostKey: string): OpeningView =>
  openingViewOf(useSyncExternalStore(openings.subscribe, openings.get), hostKey);
