/**
 * Codex's collaboration mode: `plan` for Polaris's plan PermissionMode, `default` otherwise.
 * Setting it is experimental in app-server, so it goes over its own short connection (as
 * `processes.ts` does) and persists on the thread for the Turns after it.
 */
import type { PermissionMode } from "@polaris/protocol";
import { Effect } from "effect";
import type { AppServer } from "./AppServer.ts";
import type { CollaborationMode } from "./generated/CollaborationMode.ts";
import type { ModeKind } from "./generated/ModeKind.ts";

/** The collaboration mode a permission mode asks for; the Reviewer never plans. */
export const collaborationFor = (mode: PermissionMode, readOnly = false): ModeKind =>
  mode === "plan" && readOnly !== true ? "plan" : "default";

/** `thread/settings/update`'s collaboration mode (experimental; not in the stable bindings). */
export interface CollaborationUpdate {
  readonly threadId: string;
  readonly collaborationMode: CollaborationMode;
}

/**
 * Sets the thread's collaboration mode. The mode takes precedence over a Turn's `model` and
 * `effort`, so `settings` carries the ones the next Turn runs with.
 */
export const setCollaboration = (
  appServer: AppServer,
  clientVersion: string,
  update: CollaborationUpdate
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const conn = yield* appServer.connect;
      yield* conn.request("initialize", {
        clientInfo: { name: "polaris", title: "Polaris", version: clientVersion },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
      yield* conn.notify("initialized");
      yield* conn.request("thread/settings/update", update);
    })
  );

/**
 * The thread's collaboration mode, set before each Turn with that Turn's Model, whose settings
 * outrank the Turn's own. A failure leaves the Turn supervised and is logged; when `strict`
 * (a Daybreak session, ENG-1084) it fails the Turn, since the Models could then differ.
 */
export class Collaboration {
  /** The mode the thread was last left in. */
  private mode: ModeKind;

  constructor(
    private readonly server: { readonly appServer: AppServer; readonly clientVersion: string },
    private readonly threadId: string,
    initial: ModeKind | undefined,
    private readonly options: { readonly readOnly?: boolean | undefined; readonly strict: boolean }
  ) {
    this.mode = initial ?? "default";
  }

  apply(permissionMode: PermissionMode, model: string | null, effort: string | null) {
    const mode = collaborationFor(permissionMode, this.options.readOnly);

    if ((mode === "default" && this.mode === "default") || model === null) return Effect.void;

    return setCollaboration(this.server.appServer, this.server.clientVersion, {
      threadId: this.threadId,
      collaborationMode: {
        mode,
        settings: { model, reasoning_effort: effort, developer_instructions: null },
      },
    }).pipe(
      Effect.andThen(Effect.sync(() => (this.mode = mode))),
      Effect.catch((error) =>
        this.options.strict
          ? Effect.fail(error)
          : Effect.logWarning(`codex: couldn't set the ${mode} collaboration mode`, error.message)
      )
    );
  }
}
