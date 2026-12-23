/**
 * Explicit view state (ADR 0145) for one Host's "Archive dormant sessions" value (13-6): a
 * machine per Host, kept outside the card. Every read and save takes a token and only the newest
 * one's answer lands, so a read that started before a save never puts the old value back. A read
 * asked while a save is out waits for it to settle, so it can't answer from before the save.
 */
import { createMachineStore, type MachineStore, settle } from "@polaris/view-state";
import { Data } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { IpcError, Result } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";

/** Days until a dormant session is archived; null is never. */
export type AfterDays = number | null;

export interface ArchiveContext {
  /** The newest read or save; an answer for any other is dropped. */
  readonly token: number;
  /** What the row shows: the value read or saved, or the save in flight. */
  readonly shown: AfterDays | undefined;
  /** What the Host last said it holds; a refused save goes back to it. */
  readonly held: AfterDays | undefined;
  readonly failure: string | null;
  /** A read was asked while saving: it is sent once the save settles. */
  readonly reread: boolean;
}

export type ArchiveEvent =
  | { readonly type: "read"; readonly token: number }
  | { readonly type: "answer"; readonly token: number; readonly afterDays: AfterDays }
  | { readonly type: "fail"; readonly token: number; readonly message: string }
  | { readonly type: "save"; readonly token: number; readonly afterDays: AfterDays }
  | { readonly type: "saved"; readonly token: number }
  | { readonly type: "refused"; readonly token: number };

const START: ArchiveContext = {
  token: 0,
  shown: undefined,
  held: undefined,
  failure: null,
  reread: false,
};

const read = ({ context, event }: { context: ArchiveContext; event: { token: number } }) => ({
  target: ".reading" as const,
  context: { ...context, token: event.token, failure: null },
});

/** A save needs a value on show to change; it supersedes any read or save before it. */
const save = ({
  context,
  event,
}: {
  context: ArchiveContext;
  event: { token: number; afterDays: AfterDays };
}) =>
  context.shown === undefined
    ? undefined
    : {
        target: "saving" as const,
        context: { ...context, token: event.token, shown: event.afterDays },
      };

export const archiveMachine = createMachine({
  id: "autoArchive",
  schemas: {
    context: types<ArchiveContext>(),
    events: {
      read: types<{ readonly token: number }>(),
      answer: types<{ readonly token: number; readonly afterDays: AfterDays }>(),
      fail: types<{ readonly token: number; readonly message: string }>(),
      save: types<{ readonly token: number; readonly afterDays: AfterDays }>(),
      saved: types<{ readonly token: number }>(),
      refused: types<{ readonly token: number }>(),
    },
    emitted: { reload: types<Record<string, never>>() },
  },
  context: START,
  initial: "unread",
  on: { read },
  states: {
    unread: {},
    reading: {
      on: {
        save,
        answer: ({ context, event }) =>
          event.token === context.token
            ? {
                target: "ready" as const,
                context: { ...context, shown: event.afterDays, held: event.afterDays },
              }
            : undefined,
        fail: ({ context, event }) =>
          event.token === context.token
            ? { target: "failed" as const, context: { ...context, failure: event.message } }
            : undefined,
      },
    },
    ready: { on: { save } },
    saving: {
      on: {
        save,
        read: ({ context }) => ({ context: { ...context, reread: true } }),
        saved: ({ context, event }, enq) => {
          if (event.token !== context.token) return undefined;

          if (context.reread) enq.emit({ type: "reload" });

          return {
            target: "ready" as const,
            context: { ...context, held: context.shown, reread: false },
          };
        },
        refused: ({ context, event }, enq) => {
          if (event.token !== context.token) return undefined;
          enq.emit({ type: "reload" });

          return {
            target: "ready" as const,
            context: { ...context, shown: context.held, reread: false },
          };
        },
      },
    },
    failed: {},
  },
});

export type ArchiveSnapshot = ReturnType<typeof archiveMachine.resolveState>;

/** What one Host's row shows, with the Host's Connection State. */
export type ArchiveView = Data.TaggedEnum<{
  /** The Host is away: SettingsHostRow draws Offline. */
  Offline: Record<never, never>;
  Loading: Record<never, never>;
  Failed: { readonly message: string };
  Value: { readonly afterDays: AfterDays };
}>;

export const ArchiveView = Data.taggedEnum<ArchiveView>();

export const archiveViewOf = (snapshot: ArchiveSnapshot, connected: boolean): ArchiveView => {
  if (!connected) return ArchiveView.Offline();

  if (snapshot.value === "failed")
    return ArchiveView.Failed({ message: snapshot.context.failure ?? "" });
  const { shown } = snapshot.context;

  if (shown === undefined) return ArchiveView.Loading();

  return ArchiveView.Value({ afterDays: shown });
};

export interface ArchiveClient {
  readonly read: (hostKey: string) => Promise<Result<{ readonly afterDays: AfterDays }>>;
  readonly save: (hostKey: string, afterDays: AfterDays) => Promise<Result<unknown>>;
}

const ipcClient: ArchiveClient = {
  read: (hostKey) => polaris().request("sessions.autoArchive", { hostKey }),
  save: (hostKey, afterDays) =>
    polaris().request("sessions.setAutoArchive", { hostKey, settings: { afterDays } }),
};

const rejected = (cause: unknown): Result<never> => ({
  ok: false,
  error: { code: "Unknown", message: cause instanceof Error ? cause.message : String(cause) },
});

export interface ArchiveStore extends Pick<
  MachineStore<ArchiveSnapshot, ArchiveEvent>,
  "get" | "subscribe" | "clear"
> {
  /** Asks the Host for its value, after any save out; a newer read or save drops this answer. */
  readonly read: (hostKey: string) => Promise<void>;
  /** Shows `afterDays` at once and saves it; the refusal, when it is still the newest, else null. */
  readonly save: (hostKey: string, afterDays: AfterDays) => Promise<IpcError | null>;
}

export const createArchiveStore = (client: () => ArchiveClient): ArchiveStore => {
  const store = createMachineStore(archiveMachine);
  let tokens = 0;

  const read = async (hostKey: string) => {
    const token = ++tokens;

    // While a save is out the read waits: the save's settling sends it.
    if (store.step(hostKey, { type: "read", token }).snapshot.value !== "reading") return;
    const result = await settle(() => client().read(hostKey), rejected);

    store.send(
      hostKey,
      result.ok
        ? { type: "answer", token, afterDays: result.value.afterDays }
        : { type: "fail", token, message: result.error.message }
    );
  };

  const save = async (hostKey: string, afterDays: AfterDays) => {
    const token = ++tokens;

    if (!store.send(hostKey, { type: "save", token, afterDays })) return null;
    const result = await settle(() => client().save(hostKey, afterDays), rejected);

    if (result.ok) {
      const { emitted } = store.step(hostKey, { type: "saved", token });

      if (emitted.length > 0) void read(hostKey);

      return null;
    }

    const { emitted } = store.step(hostKey, { type: "refused", token });

    if (emitted.length === 0) return null;

    void read(hostKey);

    return result.error;
  };

  return { get: store.get, subscribe: store.subscribe, clear: store.clear, read, save };
};

export const autoArchives = createArchiveStore(() => ipcClient);

export const useArchiveSnapshot = (hostKey: string): ArchiveSnapshot =>
  useSyncExternalStore(autoArchives.subscribe, () => autoArchives.get(hostKey));
