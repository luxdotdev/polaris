/**
 * A Workspace Polaris created or cloned for the user starts trusted on its Host (ADR 0124):
 * the registration records language Trust for it, as the Editor's Trust prompt would.
 */
import type { Actor, Workspace, WorkspaceOrigin } from "@polaris/protocol";
import { Context, Effect, Layer, Option, Predicate } from "effect";
import { HostLanguageEnvironment } from "../languages/composition/environment.ts";
import type { ClaimOutcome } from "../languages/trust/index.ts";

/** Who registered it, as the Engine saw the command. */
export interface Registrant {
  readonly origin: WorkspaceOrigin | undefined;
  readonly actor: Actor;
  /** Set when an Agent Session sent the command. */
  readonly agentSessionId: string | undefined;
}

/**
 * Only the user's own Client earns it: an Agent Session, an Extension, a Linked Device or a
 * Teammate claiming `created` or `cloned` registers the directory untrusted.
 */
export const startsTrusted = ({ origin, actor, agentSessionId }: Registrant): boolean =>
  (origin === "created" || origin === "cloned") &&
  Predicate.isTagged(actor, "Client") &&
  agentSessionId === undefined;

const writer = (environment: HostLanguageEnvironment["Service"]) => {
  // Loaded on the first trusted registration: Daemon startup keeps the language modules out.
  let recorder: Promise<(workspace: Workspace) => Promise<ClaimOutcome>> | null = null;

  const write = async (workspace: Workspace) => {
    recorder ??= import("./record.ts").then(({ startTrustRecorder }) =>
      startTrustRecorder(environment)
    );

    try {
      return await (
        await recorder
      )(workspace);
    } catch (error) {
      // The next registration loads it again (no private directory yet, say).
      recorder = null;
      throw error;
    }
  };

  return {
    record: (workspace: Workspace) =>
      Effect.tryPromise(() => write(workspace)).pipe(
        Effect.flatMap((outcome) =>
          outcome === "unreadable"
            ? Effect.logWarning(
                "a Trust record can't be read; the new Workspace stays undecided",
                workspace.path
              )
            : Effect.void
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("couldn't record Trust for a new Workspace", cause)
        )
      ),
  };
};

export class WorkspaceStartTrust extends Context.Service<
  WorkspaceStartTrust,
  { readonly record: (workspace: Workspace) => Effect.Effect<void> }
>()("polaris/daemon/workspaces/WorkspaceStartTrust") {
  /**
   * Writes where the language services read Trust (the Daemon's private `language-trust`).
   * Without the Host's language environment (a test's Engine alone) the service is absent.
   */
  static readonly layer = Layer.effectContext(
    Effect.map(Effect.serviceOption(HostLanguageEnvironment), (found) =>
      Option.match(found, {
        onNone: () => Context.empty(),
        onSome: (environment) => Context.make(WorkspaceStartTrust, writer(environment)),
      })
    )
  );
}
