/**
 * "Add a host" as an XState v6 pure decider (ADR 0145, 06-14): closed → choosing → adding →
 * added, where Cancel or leaving the page from any state drops a reply still on its way.
 * One form per app, so the store holds one key.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import { call } from "./hooks.tsx";

export interface Picked {
  readonly kind: "ssh" | "wsl";
  readonly alias: string;
}

export interface AddRequest {
  readonly picked: Picked;
  readonly label: string;
  readonly colour: string | null;
  readonly forwardAgent: boolean;
}

export interface AddContext {
  /** The add a reply must carry to land; each add and each close moves it on. */
  readonly attempt: number;
  readonly picked: Picked | null;
  /** The Host just added and its name, until its page opens or the form closes. */
  readonly added: { readonly key: string; readonly label: string } | null;
}

export type AddEvent =
  | { readonly type: "open" }
  | { readonly type: "pick"; readonly picked: Picked }
  | { readonly type: "add" }
  | {
      readonly type: "added";
      readonly attempt: number;
      readonly key: string;
      readonly label: string;
    }
  | { readonly type: "refused"; readonly attempt: number }
  | { readonly type: "close" };

const fresh = (attempt: number): AddContext => ({ attempt, picked: null, added: null });

const close = ({ context }: { readonly context: AddContext }) => ({
  target: "closed" as const,
  context: fresh(context.attempt + 1),
});

const open = ({ context }: { readonly context: AddContext }) => ({
  target: "choosing" as const,
  context: fresh(context.attempt),
});

export const addHostMachine = createMachine({
  id: "addHost",
  schemas: {
    context: types<AddContext>(),
    events: {
      open: types<Record<string, never>>(),
      pick: types<{ readonly picked: Picked }>(),
      add: types<Record<string, never>>(),
      added: types<{ readonly attempt: number; readonly key: string; readonly label: string }>(),
      refused: types<{ readonly attempt: number }>(),
      close: types<Record<string, never>>(),
    },
  },
  context: fresh(0),
  initial: "closed",
  states: {
    closed: { on: { open } },
    choosing: {
      on: {
        pick: ({ context, event }) => ({
          target: "choosing",
          context: { ...context, picked: event.picked },
        }),
        add: ({ context }) =>
          context.picked === null
            ? undefined
            : { target: "adding", context: { ...context, attempt: context.attempt + 1 } },
        close,
      },
    },
    adding: {
      on: {
        added: ({ context, event }) =>
          event.attempt !== context.attempt
            ? undefined
            : {
                target: "added",
                context: { ...context, added: { key: event.key, label: event.label } },
              },
        refused: ({ context, event }) =>
          event.attempt !== context.attempt ? undefined : { target: "choosing", context },
        close,
      },
    },
    added: { on: { open, close } },
  },
});

export type AddHostSnapshot = ReturnType<typeof addHostMachine.resolveState>;

const KEY = "add-host";

export const addHostStore = createMachineStore(addHostMachine);

export const useAddHost = (): AddHostSnapshot =>
  useSyncExternalStore(addHostStore.subscribe, () => addHostStore.get(KEY));

export const openAddHost = () => addHostStore.send(KEY, { type: "open" });

/** Cancel, Back from the new Host's page, or leaving Settings. */
export const closeAddHost = () => addHostStore.send(KEY, { type: "close" });

export const pickHost = (picked: Picked) => addHostStore.send(KEY, { type: "pick", picked });

/** Adds the picked Host; a refusal toasts (through `call`) and goes back to choosing. */
export const addHost = (request: AddRequest) => {
  if (!addHostStore.send(KEY, { type: "add" })) return;
  const { attempt } = addHostStore.get(KEY).context;
  const label = request.label.trim() || request.picked.alias;

  void call("machines.add", {
    kind: request.picked.kind,
    alias: request.picked.alias,
    label,
    colour: request.colour,
    forwardAgent: request.picked.kind === "wsl" ? false : request.forwardAgent,
  }).then(
    (added) =>
      addHostStore.send(
        KEY,
        added === null
          ? { type: "refused", attempt }
          : { type: "added", attempt, key: added.key, label }
      ),
    () => addHostStore.send(KEY, { type: "refused", attempt })
  );
};

/** Tests share this store. */
export const resetAddHost = () => addHostStore.clear();

/** What the form offers now: ssh aliases and WSL distros not yet added, the latter only if pickable. */
export interface Offered {
  readonly ssh: ReadonlyArray<string>;
  readonly wsl: ReadonlyArray<string>;
}

/** Add host is live only while choosing, for a pick the form still offers. */
export const canAdd = (step: AddHostSnapshot["value"], picked: Picked | null, offered: Offered) =>
  step === "choosing" && picked !== null && offered[picked.kind].includes(picked.alias);
