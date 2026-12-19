/**
 * The Product telemetry setting across the owner's Hosts (19-7) as a pure decider: one write at
 * a time, a read that a write overtook never lands, and a failed save says so once the writes end.
 */
import type { EmittedOf } from "@polaris/view-state";
import { createMachine, type EventFromLogic, types } from "xstate";
import { afterWrite, applyAction, type TelemetryAction } from "./actions.ts";
import type { HostTelemetry, SettingAccess } from "./model.ts";

/** Each read Host's status, from the same read as its setting. */
export type HostStatuses = Readonly<Record<string, HostTelemetry>>;

export interface SettingContext {
  /** The connected Hosts followed now (`keyOf`); null before the first. */
  readonly key: string | null;
  /** The last read that landed. */
  readonly read: SettingAccess;
  readonly statuses: HostStatuses;
  /** The read whose answer counts; a write or a newer read moves it on. */
  readonly ticket: number;
  /** Choices not yet written; the first is being written. */
  readonly queue: ReadonlyArray<TelemetryAction>;
  /** A choice since the last one made didn't reach every Host. */
  readonly saveFailed: boolean;
}

const LOADING: SettingAccess = { kind: "loading" };

const INITIAL: SettingContext = {
  key: null,
  read: LOADING,
  statuses: {},
  ticket: 0,
  queue: [],
  saveFailed: false,
};

/** Other Hosts: blocked or unknown goes back to checking; switches already shown stay. */
const followed = (context: SettingContext, key: string | null): SettingContext => ({
  ...context,
  key,
  read: context.read.kind === "ready" ? context.read : LOADING,
});

const reading = (context: SettingContext, key: string | null): SettingContext => ({
  ...followed(context, key),
  ticket: context.ticket + 1,
});

/** The page shows a choice at once; each Host's own answer follows the writes. */
const optimistic = (access: SettingAccess, action: TelemetryAction): SettingAccess =>
  access.kind === "ready"
    ? {
        kind: "ready",
        hosts: access.hosts.map((host) => {
          const next = applyAction(host, action);

          return next === null ? host : afterWrite(host, next);
        }),
      }
    : access;

export const settingMachine = createMachine({
  id: "telemetrySetting",
  schemas: {
    context: types<SettingContext>(),
    events: {
      /** The connected Hosts, as `keyOf` names them. */
      follow: types<{ readonly key: string }>(),
      readDone: types<{
        readonly ticket: number;
        readonly access: SettingAccess;
        readonly statuses: HostStatuses;
      }>(),
      act: types<{ readonly action: TelemetryAction }>(),
      /** The first queued choice was written; `ok` when every Host that could take it did. */
      written: types<{ readonly ok: boolean }>(),
      retry: types<Record<string, never>>(),
    },
    emitted: {
      read: types<{ readonly ticket: number }>(),
      write: types<{ readonly action: TelemetryAction }>(),
    },
  },
  context: INITIAL,
  initial: "settled",
  states: {
    settled: {
      on: {
        follow: ({ context, event }, enq) => {
          if (event.key === context.key) return undefined;
          const next = reading(context, event.key);

          enq.emit({ type: "read", ticket: next.ticket });

          return { context: next };
        },
        readDone: ({ context, event }) =>
          event.ticket === context.ticket
            ? { context: { ...context, read: event.access, statuses: event.statuses } }
            : undefined,
        act: ({ context, event }, enq) => {
          enq.emit({ type: "write", action: event.action });

          return {
            target: "writing",
            context: {
              ...context,
              ticket: context.ticket + 1,
              queue: [event.action],
              saveFailed: false,
            },
          };
        },
        retry: ({ context }, enq) => {
          const next = reading(context, context.key);

          enq.emit({ type: "read", ticket: next.ticket });

          return { context: { ...next, saveFailed: false } };
        },
      },
    },
    writing: {
      on: {
        // The Hosts are read again once the writes end.
        follow: ({ context, event }) =>
          event.key === context.key ? undefined : { context: followed(context, event.key) },
        act: ({ context, event }) => ({
          context: { ...context, queue: [...context.queue, event.action], saveFailed: false },
        }),
        written: ({ context, event }, enq) => {
          const [done, ...queue] = context.queue;

          // A choice the Hosts took stays shown until the read after the last write.
          const read =
            event.ok && done !== undefined ? optimistic(context.read, done) : context.read;

          const settled = { ...context, read, queue, saveFailed: context.saveFailed || !event.ok };

          const [next] = queue;

          if (next !== undefined) {
            enq.emit({ type: "write", action: next });

            return { context: settled };
          }

          enq.emit({ type: "read", ticket: context.ticket + 1 });

          return { target: "settled", context: { ...settled, ticket: context.ticket + 1 } };
        },
      },
    },
  },
});

export type SettingSnapshot = ReturnType<typeof settingMachine.resolveState>;

export type SettingEvent = EventFromLogic<typeof settingMachine>;

/** What a step asks the runner to do: read every Host, or write the first queued choice. */
export type SettingEffect = EmittedOf<typeof settingMachine>;

export interface SettingView {
  /** The last read with every choice not yet written applied. */
  readonly access: SettingAccess;
  readonly saving: boolean;
  /** Shown once the writes end: a choice didn't reach every Host, and the switches show where it stands. */
  readonly saveFailed: boolean;
}

export const settingViewOf = ({ context }: SettingSnapshot): SettingView => ({
  access: context.queue.reduce(optimistic, context.read),
  saving: context.queue.length > 0,
  saveFailed: context.queue.length === 0 && context.saveFailed,
});
