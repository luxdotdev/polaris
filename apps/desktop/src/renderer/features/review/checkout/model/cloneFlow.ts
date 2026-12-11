/**
 * "Clone on…" as a pure decider (08-8, ADR 0145): cloning → registering the folder as a
 * Workspace → added, or failed with what went wrong; forgotten once a Workspace holds the
 * repository. One snapshot per repository, outside any component.
 */
import { createMachine, types } from "xstate";
import { inSentence } from "../../../../../shared/clientCopy.ts";

export interface CloneContext {
  readonly hostKey: string;
  /** The Host's label. */
  readonly host: string;
  readonly path: string;
  readonly message: string | null;
}

const EMPTY: CloneContext = { hostKey: "", host: "", path: "", message: null };

const start = ({
  event,
}: {
  readonly event: { readonly hostKey: string; readonly host: string; readonly path: string };
}) => ({
  target: "cloning" as const,
  context: { hostKey: event.hostKey, host: event.host, path: event.path, message: null },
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
      start: types<{ readonly hostKey: string; readonly host: string; readonly path: string }>(),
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
    cloning: {
      on: {
        unopened: failed(() => "Couldn’t open a terminal on the host"),
        exited: ({ context, event }) =>
          event.code === 0
            ? { target: "registering" as const }
            : {
                target: "failed" as const,
                context: {
                  ...context,
                  message: `git clone exited with code ${event.code ?? "?"}; its output is in the terminal`,
                },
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
