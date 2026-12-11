/**
 * "Clone on…" as a pure decider (08-8, ADR 0145): locating a free folder → cloning → registering
 * it as a Workspace → added, or failed with what went wrong; forgotten once a Workspace holds the
 * repository. One snapshot per repository, outside any component.
 */
import { createMachine, types } from "xstate";
import { inSentence } from "../../../../../shared/clientCopy.ts";

export interface CloneContext {
  readonly hostKey: string;
  /** The Host's label. */
  readonly host: string;
  /** Empty while a free folder is looked for. */
  readonly path: string;
  readonly message: string | null;
  /** A Workspace came to hold the repository while git ran: nothing is left to add. */
  readonly held: boolean;
}

const EMPTY: CloneContext = { hostKey: "", host: "", path: "", message: null, held: false };

const start = ({
  event,
}: {
  readonly event: { readonly hostKey: string; readonly host: string };
}) => ({
  target: "locating" as const,
  context: { ...EMPTY, hostKey: event.hostKey, host: event.host },
});

const failed =
  (message: (context: CloneContext) => string) =>
  ({ context }: { readonly context: CloneContext }) => ({
    target: "failed" as const,
    context: { ...context, message: message(context) },
  });

const forget = () => ({ target: "idle" as const, context: EMPTY });

export const cloneMachine = createMachine({
  id: "reviewClone",
  schemas: {
    context: types<CloneContext>(),
    events: {
      start: types<{ readonly hostKey: string; readonly host: string }>(),
      /** The free folder the clone goes into. */
      located: types<{ readonly path: string }>(),
      /** No terminal opened on the Host. */
      unopened: types<Record<string, never>>(),
      exited: types<{ readonly code: number | null }>(),
      /** The terminal's feed ended with no exit: the Host dropped mid-clone. */
      lost: types<Record<string, never>>(),
      registered: types<{ readonly ok: boolean }>(),
      /** A Workspace holds the repository now. */
      held: types<Record<string, never>>(),
    },
  },
  context: EMPTY,
  initial: "idle",
  states: {
    idle: { on: { start } },
    locating: {
      on: {
        located: ({ context, event }) => ({
          target: "cloning" as const,
          context: { ...context, path: event.path },
        }),
        held: forget,
      },
    },
    cloning: {
      on: {
        unopened: failed(() => "Couldn’t open a terminal on the host"),
        // git still runs: it is forgotten once it exits, never added as a second Workspace.
        held: ({ context }) => (context.held ? undefined : { context: { ...context, held: true } }),
        exited: ({ context, event }) => {
          if (event.code === 0) return context.held ? forget() : { target: "registering" as const };

          return {
            target: "failed" as const,
            context: {
              ...context,
              message: `git clone exited with code ${event.code ?? "?"}; its output is in the terminal`,
            },
          };
        },
        lost: failed(
          (c) =>
            `Lost the connection to ${inSentence(c.host)} during the clone; its output is in the terminal`
        ),
      },
    },
    registering: {
      on: {
        registered: ({ context, event }) =>
          event.ok
            ? { target: "added" as const }
            : {
                target: "failed" as const,
                context: {
                  ...context,
                  message: `Cloned into ${context.path}, but it couldn’t be added as a workspace`,
                },
              },
        held: forget,
      },
    },
    /** Waiting for the PR list to match the new Workspace. */
    added: { on: { held: forget } },
    failed: { on: { start, held: forget } },
  },
});
